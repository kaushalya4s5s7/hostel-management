import "server-only";
import { and, eq, gt, isNull, desc } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import { platformRoles, supportAccessGrants, user } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { normalizeEmail } from "../identity/email";

/*
 * Limited, audited support access (F17.3): the owner grants a platform operator read-only
 * access for 1 to SUPPORT_ACCESS_MAX_HOURS hours; revocable at any time; at most one unrevoked
 * grant per operator per organisation. While it is active the operator's getCtx is a support
 * context (see resolveCtx); every use is audited once an hour (`support.accessed`).
 */

export interface AccessDeps {
  database?: Database;
  clock?: Clock;
  limits?: { SUPPORT_ACCESS_MAX_HOURS: number };
}

const HOUR_MS = 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fieldError(field: string, message: string): never {
  throw new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

export const grantSupportAccessSchema = z.strictObject({
  email: z
    .string({ error: "Enter an email address." })
    .transform(normalizeEmail)
    .pipe(z.email("Enter an email address like name@example.com.")),
  hours: z
    .number({ error: "Enter the number of hours." })
    .int("Use a whole number of hours.")
    .min(1, "Use 1 or more."),
  reason: z.string({ error: "Give a reason." }).trim().min(1, "Give a reason.").max(500),
});

/** The owner grants an operator (a user holding a platform role) read-only access. */
export async function grantSupportAccess(
  ctx: AuthzCtx,
  rawInput: z.input<typeof grantSupportAccessSchema>,
  deps: AccessDeps = {},
): Promise<{ grantId: string; expiresAt: Date }> {
  authorize(ctx, "org.owner");
  const input = grantSupportAccessSchema.parse(rawInput);
  const maxHours = (deps.limits ?? env()).SUPPORT_ACCESS_MAX_HOURS;
  if (input.hours > maxHours) fieldError("hours", `Use ${maxHours} or fewer.`);
  const database = deps.database ?? db();
  const now = (deps.clock ?? systemClock).now();

  const [operator] = await database
    .select({ id: user.id })
    .from(user)
    .innerJoin(platformRoles, eq(platformRoles.userId, user.id))
    .where(eq(user.email, input.email))
    .limit(1);
  if (!operator) fieldError("email", "That person isn't a support operator.");

  const expiresAt = new Date(now.getTime() + input.hours * HOUR_MS);
  return withTenant(
    ctx,
    async (tx) => {
      const [existing] = await tx
        .select({ id: supportAccessGrants.id, expiresAt: supportAccessGrants.expiresAt })
        .from(supportAccessGrants)
        .where(
          and(
            eq(supportAccessGrants.operatorUserId, operator.id),
            isNull(supportAccessGrants.revokedAt),
          ),
        )
        .for("update");
      if (existing) {
        if (existing.expiresAt.getTime() > now.getTime()) {
          throw new AppError("CONFLICT", "That operator already has access. Revoke it first.");
        }
        // An expired grant only holds the "one per operator" slot: close it out.
        await tx
          .update(supportAccessGrants)
          .set({ revokedAt: existing.expiresAt })
          .where(eq(supportAccessGrants.id, existing.id));
      }
      const [grant] = await tx
        .insert(supportAccessGrants)
        .values({
          orgId: ctx.orgId,
          operatorUserId: operator.id,
          grantedBy: ctx.userId,
          reason: input.reason,
          expiresAt,
        })
        .returning({ id: supportAccessGrants.id });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "support.access_granted",
        entity: { type: "support_access_grant", id: grant!.id },
        reason: input.reason,
        after: { operatorUserId: operator.id, expiresAt: expiresAt.toISOString() },
      });
      return { grantId: grant!.id, expiresAt };
    },
    database,
  );
}

export const revokeSupportAccessSchema = z.strictObject({ grantId: z.string().max(64) });

/** Ends a grant now. Another organisation's grant → NOT_FOUND; an ended one stays as it is. */
export async function revokeSupportAccess(
  ctx: AuthzCtx,
  rawInput: z.input<typeof revokeSupportAccessSchema>,
  deps: AccessDeps = {},
): Promise<{ grantId: string }> {
  authorize(ctx, "org.owner");
  const input = revokeSupportAccessSchema.parse(rawInput);
  if (!UUID.test(input.grantId)) throw new AppError("NOT_FOUND", "We couldn't find that.");
  const now = (deps.clock ?? systemClock).now();
  return withTenant(
    ctx,
    async (tx) => {
      const [grant] = await tx
        .select({
          id: supportAccessGrants.id,
          operatorUserId: supportAccessGrants.operatorUserId,
          revokedAt: supportAccessGrants.revokedAt,
        })
        .from(supportAccessGrants)
        .where(eq(supportAccessGrants.id, input.grantId))
        .for("update");
      if (!grant) throw new AppError("NOT_FOUND", "We couldn't find that.");
      if (grant.revokedAt) return { grantId: grant.id };
      await tx
        .update(supportAccessGrants)
        .set({ revokedAt: now })
        .where(eq(supportAccessGrants.id, grant.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "support.access_revoked",
        entity: { type: "support_access_grant", id: grant.id },
        after: { operatorUserId: grant.operatorUserId },
      });
      return { grantId: grant.id };
    },
    deps.database ?? db(),
  );
}

export interface GrantView {
  id: string;
  operatorEmail: string;
  reason: string;
  expiresAt: Date;
}

/** The unexpired, unrevoked grants of the organisation (owner only). */
export async function listActiveGrants(ctx: AuthzCtx, deps: AccessDeps = {}): Promise<GrantView[]> {
  authorize(ctx, "org.owner");
  const now = (deps.clock ?? systemClock).now();
  return withTenant(
    ctx,
    (tx) =>
      tx
        .select({
          id: supportAccessGrants.id,
          operatorEmail: user.email,
          reason: supportAccessGrants.reason,
          expiresAt: supportAccessGrants.expiresAt,
        })
        .from(supportAccessGrants)
        .innerJoin(user, eq(user.id, supportAccessGrants.operatorUserId))
        .where(and(isNull(supportAccessGrants.revokedAt), gt(supportAccessGrants.expiresAt, now)))
        .orderBy(desc(supportAccessGrants.createdAt)),
    deps.database ?? db(),
  );
}

/**
 * Called when a support context loads a page: audits `support.accessed` (actor role `support`),
 * at most once per hour per grant. The grant row is locked, so concurrent page views write one
 * row. A no-op for an ordinary member.
 */
export async function recordSupportAccess(
  ctx: AuthzCtx & { support?: { until: Date; grantId: string } },
  deps: AccessDeps = {},
): Promise<boolean> {
  if (!ctx.support) return false;
  const { grantId } = ctx.support;
  const now = (deps.clock ?? systemClock).now();
  return withTenant(
    ctx,
    async (tx) => {
      const [grant] = await tx
        .select({ lastAuditedAt: supportAccessGrants.lastAuditedAt })
        .from(supportAccessGrants)
        .where(eq(supportAccessGrants.id, grantId))
        .for("update");
      if (!grant) return false;
      if (grant.lastAuditedAt && now.getTime() - grant.lastAuditedAt.getTime() < HOUR_MS) {
        return false;
      }
      await tx
        .update(supportAccessGrants)
        .set({ lastAuditedAt: now })
        .where(eq(supportAccessGrants.id, grantId));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: "support" },
        action: "support.accessed",
        entity: { type: "support_access_grant", id: grantId },
        after: { until: ctx.support!.until.toISOString() },
      });
      return true;
    },
    deps.database ?? db(),
  );
}
