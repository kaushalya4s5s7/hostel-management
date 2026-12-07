import "server-only";
import { randomUUID } from "node:crypto";
import { eq, like, or } from "drizzle-orm";
import { z } from "zod";

import { recordAudit } from "../audit/record";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import { account, memberships, organizations, user } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { env } from "../env";
import { requestLogger, type Logger } from "../logger";
import { createTrialSubscription } from "../subscriptions/service";
import { auth as defaultAuth, type Auth } from "./auth";
import { normalizeEmail } from "./email";
import { checkPassword } from "./password";
import { nextFreeSlug, slugFromName } from "./slug";
import { addressThrottleKey, hitThrottle } from "./throttle";

const NAME_MAX = 100;

/** `signUpOwner` input (doc 03 §3.3). The password policy runs in the handler: `WEAK_PASSWORD`. */
export const signUpOwnerSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter your name.").max(NAME_MAX, "Use at most 100 characters."),
  email: z
    .string()
    .transform(normalizeEmail)
    .pipe(z.email("Enter an email address like name@example.com.")),
  password: z.string().max(1024, "Use at most 128 characters."),
  orgName: z
    .string()
    .trim()
    .min(1, "Enter the name of your hostel or PG.")
    .max(NAME_MAX, "Use at most 100 characters."),
});
export type SignUpOwnerInput = z.input<typeof signUpOwnerSchema>;

export interface SignUpOwnerResult {
  userId: string;
  orgId: string;
  slug: string;
  email: string;
}

/** Attempts at a free slug when concurrent sign-ups take the same one (spec edge case). */
const SLUG_ATTEMPTS = 5;

const EMAIL_TAKEN_MESSAGE = "An account with this email already exists. Sign in instead.";

export interface SignUpOwnerDependencies {
  auth?: Auth;
  database?: Database;
  clock?: Clock;
  /**
   * The client address of the HTTP request (the server action passes it; null when the proxy
   * could not resolve one, and those requests share one counter). Leave it out only outside a
   * request (scripts, tests): then no per-address limit applies.
   */
  clientIp?: string | null;
  /** Defaults to `SIGN_UP_MAX_PER_HOUR`. */
  maxSignUpsPerHour?: number;
  /**
   * Length of the new organisation's trial. The sign-up action passes `TRIAL_DAYS` from the
   * env module; scripts and tests leave it out and get the documented default (14).
   */
  trialDays?: number;
  /** Parent of the request logger; defaults to the process logger. */
  logger?: Logger;
}

/** [added] Owner sign-ups per client address per hour (spec: `RATE_LIMITED`). */
async function limitSignUps(
  database: Database,
  clientIp: string | null,
  max: number,
  now: Date,
  parentLogger: Logger | undefined,
): Promise<void> {
  const result = await hitThrottle(
    database,
    addressThrottleKey("sign-up", clientIp),
    { max, windowSeconds: 3600 },
    now,
  );
  if (result.allowed) return;
  (await requestLogger(parentLogger)).warn(
    { reason: "auth.rate_limited", scope: "sign-up" },
    "sign-up rate limited",
  );
  const minutes = Math.ceil(result.retryAfterSeconds / 60);
  throw new AppError(
    "RATE_LIMITED",
    `Too many new accounts from this network. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
  );
}

/**
 * Open sign-up (ADR-021): the user, their credential, a new organisation with a slug from its
 * name, an active owner membership with all properties and the `organization.created` audit
 * row, in one transaction (AC1). Then a verification code is sent; a mail failure does not undo
 * the sign-up (the user can ask for a new code).
 *
 * Owners must enrol TOTP, so the MFA-protected password rule (8+) applies (ADR-004).
 * Errors: `EMAIL_TAKEN`, `WEAK_PASSWORD`, `VALIDATION_FAILED`, `RATE_LIMITED` (per address).
 */
export async function signUpOwner(
  rawInput: SignUpOwnerInput,
  deps: SignUpOwnerDependencies = {},
): Promise<SignUpOwnerResult> {
  const input = signUpOwnerSchema.parse(rawInput);
  const auth = deps.auth ?? defaultAuth();
  const database = deps.database ?? db();
  if (deps.clientIp !== undefined) {
    await limitSignUps(
      database,
      deps.clientIp,
      deps.maxSignUpsPerHour ?? env().SIGN_UP_MAX_PER_HOUR,
      (deps.clock ?? systemClock).now(),
      deps.logger,
    );
  }

  const policy = checkPassword(input.password, true);
  if (!policy.ok) {
    throw new AppError("WEAK_PASSWORD", policy.message, { password: [policy.message] });
  }

  // Hashing is slow on purpose; do it before the transaction holds a connection.
  const context = await auth.$context;
  const passwordHash = await context.password.hash(input.password);
  const base = slugFromName(input.orgName);

  for (let attempt = 1; ; attempt++) {
    const orgId = randomUUID();
    const userId = context.generateId({ model: "user" }) || randomUUID();
    const accountId = context.generateId({ model: "account" }) || randomUUID();
    try {
      const result = await withTenant(
        { orgId },
        async (tx) => {
          const [existing] = await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.email, input.email))
            .limit(1);
          if (existing)
            throw new AppError("EMAIL_TAKEN", EMAIL_TAKEN_MESSAGE, {
              email: [EMAIL_TAKEN_MESSAGE],
            });

          const taken = await tx
            .select({ slug: organizations.slug })
            .from(organizations)
            .where(or(eq(organizations.slug, base), like(organizations.slug, `${base}-%`)));
          const slug = nextFreeSlug(
            base,
            taken.map((row) => row.slug),
          );

          await tx.insert(user).values({ id: userId, name: input.name, email: input.email });
          await tx.insert(account).values({
            id: accountId,
            accountId: userId,
            providerId: "credential",
            userId,
            password: passwordHash,
          });
          await tx.insert(organizations).values({ id: orgId, name: input.orgName, slug });
          await tx.insert(memberships).values({
            orgId,
            userId,
            role: "owner",
            allProperties: true,
            status: "active",
          });
          await recordAudit(tx, {
            orgId,
            actor: { userId, role: "owner" },
            action: "organization.created",
            entity: { type: "organization", id: orgId },
            after: { name: input.orgName, slug },
          });
          // F17.1: every organisation has one subscription; a new one starts a trial.
          await createTrialSubscription(
            tx,
            orgId,
            (deps.clock ?? systemClock).now(),
            deps.trialDays,
          );
          return { userId, orgId, slug, email: input.email };
        },
        database,
      );
      await sendVerificationCode(auth, result.email);
      return result;
    } catch (error) {
      const constraint = uniqueViolation(error);
      if (constraint === "user_email_unique") {
        throw new AppError("EMAIL_TAKEN", EMAIL_TAKEN_MESSAGE, { email: [EMAIL_TAKEN_MESSAGE] });
      }
      if (constraint === "organizations_slug_unique" && attempt < SLUG_ATTEMPTS) continue;
      throw error;
    }
  }
}

/** The constraint a unique violation (23505) names, if `error` is one. */
function uniqueViolation(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" ? cause.constraint : undefined;
}

/** Sends (or re-sends) the email verification code; never fails the caller. */
async function sendVerificationCode(auth: Auth, email: string): Promise<void> {
  try {
    await auth.api.sendVerificationOTP({ body: { email, type: "email-verification" } });
  } catch (error) {
    const log = await requestLogger();
    log.error(
      {
        reason: "auth.verification_send_failed",
        errorName: error instanceof Error ? error.name : typeof error,
      },
      "verification code not sent",
    );
  }
}
