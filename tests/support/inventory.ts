import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createAuth } from "@/server/identity/auth";
import { resolveCtx, type Ctx } from "@/server/identity/ctx";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { appDatabaseUrl } from "./database";

/**
 * Setup shared by the properties-and-inventory tests: organisations with a verified owner,
 * staff of any role with any property scope, and the request context as getCtx builds it.
 * The pool has several connections so that concurrent calls really race.
 */
export const pool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
export const database = drizzle({ client: pool, schema });

const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-inventory",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  APP_ENV: "test" as const,
  OTP_VALID_MINUTES: 10,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 1000,
  MFA_MAX_FAILURES: 10,
  MFA_LOCKOUT_MINUTES: 15,
};
export const auth = createAuth({
  database,
  config,
  sendCode: async () => {},
  logger: createLogger({ level: "silent" }),
});

export const deps = { database };
/** Deps for the room services: the bed limit is injected, the clock is the test's own. */
export const roomDeps = { database, limits: { MAX_BEDS_PER_ROOM: 20 } };
export const run = randomUUID().slice(0, 8);
const PASSWORD = "blue mango rides daily";
let counter = 0;
export const next = () => ++counter;

export type Org = { orgId: string; slug: string; ownerId: string; ownerCtx: Ctx };
export type Role = Ctx["role"];

/** The context of `userId` in `slug`, as getCtx would build it (no session needed). */
export async function ctxOf(userId: string, slug: string): Promise<Ctx> {
  const result = await resolveCtx(
    database,
    {
      sessionId: `s-${userId}`,
      userId,
      name: userId,
      email: `${userId}@session.example`,
      emailVerified: true,
      twoFactorEnabled: true,
      activeMembershipId: null,
    },
    slug,
  );
  if (result.status !== "ok") throw new Error(`no ctx for ${userId} in ${slug}`);
  return result.ctx;
}

/** A new organisation with a verified owner. */
export async function newOrg(label: string): Promise<Org> {
  const result = await signUpOwner(
    {
      name: label,
      email: `${label}-${run}-${next()}@inventory.example`,
      password: PASSWORD,
      orgName: `${label} PG ${run} ${next()}`,
    },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return {
    orgId: result.orgId,
    slug: result.slug,
    ownerId: result.userId,
    ownerCtx: await ctxOf(result.userId, result.slug),
  };
}

/** A staff member of `org` in `role`, with every property or exactly the listed ones. */
export async function newStaff(
  org: Org,
  role: Role,
  scope: "all" | readonly string[] = "all",
): Promise<{ userId: string; membershipId: string; ctx: Ctx }> {
  const userId = `${role}-${run}-${next()}`;
  await database.insert(schema.user).values({
    id: userId,
    name: userId,
    email: `${userId}@inventory.example`,
    emailVerified: true,
  });
  const membershipId = await withTenant(
    { orgId: org.orgId },
    async (tx) => {
      const [row] = await tx
        .insert(schema.memberships)
        .values({ orgId: org.orgId, userId, role, allProperties: scope === "all" })
        .returning({ id: schema.memberships.id });
      if (scope !== "all" && scope.length > 0) {
        await tx.insert(schema.membershipProperties).values(
          scope.map((propertyId) => ({
            orgId: org.orgId,
            membershipId: row!.id,
            propertyId,
          })),
        );
      }
      return row!.id;
    },
    database,
  );
  return { userId, membershipId, ctx: await ctxOf(userId, org.slug) };
}

/** The error code an action fails with (or "ok"). */
export async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (error === null) return "ok";
  if (!(error instanceof AppError)) throw error;
  return error.code;
}

/** The fields named by a failed validation (a ZodError, or an AppError carrying field errors). */
export async function fieldErrorsOf(promise: Promise<unknown>): Promise<string[]> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (error instanceof AppError && error.fieldErrors) return Object.keys(error.fieldErrors);
  if (!(error instanceof Error) || !("issues" in error)) throw new Error("expected field errors");
  return (error as { issues: { path: PropertyKey[] }[] }).issues.map((issue) =>
    String(issue.path[0]),
  );
}

/* ===== track B: subscriptions-and-support (appended) ===== */

/** Puts an organisation on a seeded plan (test setup; the platform console's changePlan does this in the app). */
export async function setPlan(
  org: { orgId: string },
  planCode: "free" | "starter" | "professional" | "business",
): Promise<void> {
  const [plan] = await database
    .select({ id: schema.plans.id })
    .from(schema.plans)
    .where(eq(schema.plans.code, planCode));
  await withTenant(
    { orgId: org.orgId },
    (tx) =>
      tx
        .update(schema.subscriptions)
        .set({ planId: plan!.id })
        .where(eq(schema.subscriptions.orgId, org.orgId)),
    database,
  );
}

/** Sets an organisation's stored subscription (test setup: statuses and dates for the Clock). */
export async function setSubscription(
  org: { orgId: string },
  values: {
    status: "trialing" | "active" | "read_only" | "closed";
    trialEndsAt?: Date | null;
    currentPeriodEnd?: Date | null;
  },
): Promise<void> {
  await withTenant(
    { orgId: org.orgId },
    (tx) =>
      tx
        .update(schema.subscriptions)
        .set({
          status: values.status,
          trialEndsAt: values.trialEndsAt ?? null,
          currentPeriodEnd: values.currentPeriodEnd ?? null,
          // subscriptions part 2: a closed subscription records its closure (check constraint)
          ...(values.status === "closed"
            ? {
                closedAt: new Date(),
                purgeAfter: new Date(Date.now() + 30 * 86_400_000),
                statusBeforeClosure: "active" as const,
              }
            : { closedAt: null, purgeAfter: null, statusBeforeClosure: null }),
        })
        .where(eq(schema.subscriptions.orgId, org.orgId)),
    database,
  );
}
