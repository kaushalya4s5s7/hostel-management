import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";
import { emailOTP } from "better-auth/plugins";
import { db, type Database } from "../db/client";
import * as schema from "../db/schema";
import { env, type Env } from "../env";
import { logger } from "../logger";
import { resetCodeMail, sendMail, verificationCodeMail, type MailMessage } from "../mail";
import { normalizeEmail } from "./email";
import { checkPassword } from "./password";
import { userHasMfa } from "./mfa";

/**
 * Better Auth (ADR-004, ADR-021): email + password, sessions in Postgres, email codes for
 * verification and reset only (never as a sign-in factor), rate limits in the database.
 *
 * What it does **not** do: create accounts. Owners are created by `signUpOwner` together with
 * their organisation in one transaction, and staff by accepting an invitation (ticket 07), so
 * the library's own sign-up and code sign-in endpoints are switched off.
 */

/** The two purposes a code is ever sent for. */
export type CodePurpose = "email-verification" | "forget-password";
export type SendCode = (message: {
  email: string;
  code: string;
  purpose: CodePurpose;
}) => Promise<void>;

export type AuthConfig = Pick<
  Env,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "APP_ENV" | "OTP_VALID_MINUTES" | "OTP_MAX_ATTEMPTS"
>;

export interface AuthDependencies {
  database: Database;
  config: AuthConfig;
  sendCode: SendCode;
}

/** Upper bound the library checks before hashing; the policy's own maximum (128) is stricter. */
const HASH_INPUT_MAX = 512;

/** Endpoints this product does not offer (see above); they answer 404. */
const DISABLED_PATHS = [
  "/sign-up/email",
  "/sign-in/email-otp",
  // Link-based verification and reset: codes are used instead.
  "/send-verification-email",
  "/verify-email",
  "/request-password-reset",
  "/reset-password",
  // Changing the email needs its own flow (demo accounts may not change it, ADR-021).
  "/change-email",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
];

/** Where a new password arrives, and in which body field: the policy runs before each. */
const PASSWORD_FIELDS: Record<string, "password" | "newPassword"> = {
  "/email-otp/reset-password": "password",
  "/change-password": "newPassword",
  "/set-password": "newPassword",
};

const ALLOWED_CODE_TYPES: readonly string[] = ["email-verification", "forget-password"];

function weakPassword(message: string): APIError {
  return new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message });
}

export function createAuth({ database, config, sendCode }: AuthDependencies) {
  const policy = createAuthMiddleware(async (ctx) => {
    const body = ctx.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== "object") return;

    // The OTP endpoint would send codes for sign-in or an email change too.
    if (
      ctx.path === "/email-otp/send-verification-otp" &&
      !ALLOWED_CODE_TYPES.includes(String(body.type))
    ) {
      throw new APIError("BAD_REQUEST", {
        code: "VALIDATION_FAILED",
        message: "Unknown code type.",
      });
    }

    const field = PASSWORD_FIELDS[ctx.path];
    if (field) {
      const password = body[field];
      if (typeof password !== "string") return; // the endpoint's own schema rejects it
      const userId =
        ctx.path === "/email-otp/reset-password"
          ? await userIdByEmail(database, normalizeEmail(String(body.email ?? "")))
          : (await getSessionFromCtx(ctx))?.user.id;
      const result = checkPassword(password, userId ? await userHasMfa(database, userId) : false);
      if (!result.ok) throw weakPassword(result.message);
    }

    // Emails are trimmed and lower-case everywhere (spec edge case).
    if (typeof body.email === "string") {
      return { context: { body: { ...body, email: normalizeEmail(body.email) } } };
    }
  });

  return betterAuth({
    appName: "Hostel Management",
    secret: config.BETTER_AUTH_SECRET,
    ...(config.BETTER_AUTH_URL ? { baseURL: config.BETTER_AUTH_URL } : {}),
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: 8,
      maxPasswordLength: HASH_INPUT_MAX,
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      // An unverified user who tries to sign in gets a fresh code instead of a session.
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    session: {
      // No cookie cache: a deleted session row ends access on the very next request (F14.2).
      cookieCache: { enabled: false },
      additionalFields: {
        // The role this session acts in (identity-and-access-04); set by the server only.
        activeMembershipId: { type: "string", required: false, input: false },
      },
    },
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      // Native joins: the per-request session lookup is one query, session ⋈ user (getCtx).
      database: { joins: true },
      useSecureCookies: config.APP_ENV === "production",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    },
    disabledPaths: DISABLED_PATHS,
    hooks: { before: policy },
    telemetry: { enabled: false },
    logger: {
      level: "warn",
      // The library's message only: its extra arguments can carry request data.
      log: (level, message) => {
        const method = level === "error" ? "error" : level === "warn" ? "warn" : "info";
        logger()[method]({ reason: "auth.library" }, message);
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: config.OTP_VALID_MINUTES * 60,
        allowedAttempts: config.OTP_MAX_ATTEMPTS,
        storeOTP: "hashed",
        disableSignUp: true,
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "email-verification" || type === "forget-password") {
            await sendCode({ email, code: otp, purpose: type });
          }
        },
      }),
      // Must stay last: it copies Set-Cookie from auth calls made in server actions.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

async function userIdByEmail(database: Database, email: string): Promise<string | undefined> {
  const [row] = await database
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);
  return row?.id;
}

/**
 * Sends a code by email with the template for its purpose; never throws (`sendMail` logs
 * `mail.send_failed`), so a mail outage can't fail the sign-up that triggered it.
 */
export function createCodeSender(
  send: (message: MailMessage) => Promise<boolean>,
  validMinutes: number,
): SendCode {
  return async ({ email, code, purpose }) => {
    const content =
      purpose === "email-verification"
        ? verificationCodeMail({ code, validMinutes })
        : resetCodeMail({ code, validMinutes });
    await send({ ...content, to: email });
  };
}

const globalForAuth = globalThis as unknown as { hostelAuth?: Auth };

/** The process's Better Auth instance, on the shared pool and the configured mailer. */
export function auth(): Auth {
  if (!globalForAuth.hostelAuth) {
    const config = env();
    globalForAuth.hostelAuth = createAuth({
      database: db(),
      config,
      sendCode: createCodeSender(sendMail, config.OTP_VALID_MINUTES),
    });
  }
  return globalForAuth.hostelAuth;
}
