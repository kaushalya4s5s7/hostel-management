import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import { invitations, subscriptions, supportAccessGrants } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { subscriptionFor } from "./service";
import { addDays } from "./status";

/*
 * Account closure (F17.2; spec subscriptions-part-2, [added] A102): the owner closes the
 * account, the data stays for `CLOSURE_RETENTION_DAYS`, and the owner can reopen until then;
 * after the window a platform admin purges it (`src/server/platform/purge.ts`). `org.close` is
 * classified `read`, so closing and reopening work in every status, and never for a support
 * context. Each transition locks the subscription row first (R47), so closure, reopening,
 * purge and the platform actions are totally ordered.
 */

export interface ClosureDeps {
  database?: Database;
  clock?: Clock;
  limits?: { CLOSURE_RETENTION_DAYS: number };
}

/** What closing needs from the request context (`Ctx` satisfies it). */
export interface ClosureCtx extends AuthzCtx {
  orgSlug: string;
  isDemo: boolean;
}

export const requestClosureSchema = z.strictObject({
  confirmSlug: z.string({ error: "Type the organisation's slug to confirm." }).max(64),
  reason: z
    .string()
    .trim()
    .max(500, "Use 500 characters or fewer.")
    .optional()
    .transform((value) => (value ? value : undefined)),
});

function fieldError(field: string, message: string): never {
  throw new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

/**
 * Closes the organisation. From trialing, active, grace or read-only; the stored status is
 * kept in `status_before_closure`, active support grants and pending invitations are revoked,
 * and the purge date is `now + CLOSURE_RETENTION_DAYS` — all in one transaction, one audit row.
 */
export async function requestClosure(
  ctx: ClosureCtx,
  rawInput: z.input<typeof requestClosureSchema>,
  deps: ClosureDeps = {},
): Promise<{ closedAt: Date; purgeAfter: Date }> {
  authorize(ctx, "org.close");
  const input = requestClosureSchema.parse(rawInput);
  if (ctx.isDemo) throw new AppError("FORBIDDEN", "The demo organisation can't be closed.");
  if (input.confirmSlug !== ctx.orgSlug) {
    fieldError("confirmSlug", "Type the organisation's slug exactly to confirm.");
  }
  const retentionDays = (deps.limits ?? env()).CLOSURE_RETENTION_DAYS;
  const now = (deps.clock ?? systemClock).now();
  const purgeAfter = addDays(now, retentionDays);
  return withTenant(
    ctx,
    async (tx) => {
      const subscription = await subscriptionFor(tx, ctx.orgId, "update");
      if (!subscription) throw new Error("organisation has no subscription");
      if (subscription.storedStatus === "closed") {
        throw new AppError("INVALID_TRANSITION", "This organisation is already closed.");
      }
      await tx
        .update(subscriptions)
        .set({
          status: "closed",
          statusBeforeClosure: subscription.storedStatus,
          closedAt: now,
          closedBy: ctx.userId,
          purgeAfter,
          updatedAt: now,
        })
        .where(eq(subscriptions.orgId, ctx.orgId));
      // An operator can't keep reading a closed organisation: every live grant ends now.
      const grants = await tx
        .update(supportAccessGrants)
        .set({ revokedAt: now })
        .where(
          and(
            eq(supportAccessGrants.orgId, ctx.orgId),
            isNull(supportAccessGrants.revokedAt),
            gt(supportAccessGrants.expiresAt, now),
          ),
        )
        .returning({ id: supportAccessGrants.id });
      // Nobody can join a closed organisation: pending invitations are revoked.
      const pending = await tx
        .update(invitations)
        .set({ revokedAt: now })
        .where(
          and(
            eq(invitations.orgId, ctx.orgId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .returning({ id: invitations.id });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "org.closed",
        entity: { type: "organization", id: ctx.orgId },
        reason: input.reason ?? null,
        before: { status: subscription.storedStatus },
        after: {
          status: "closed",
          purgeAfter: purgeAfter.toISOString(),
          revokedGrants: grants.length,
          revokedInvitations: pending.length,
        },
      });
      return { closedAt: now, purgeAfter };
    },
    deps.database ?? db(),
  );
}

/**
 * Reopens a closed organisation while `now < purge_after`: restores `status_before_closure`
 * and clears the closure. The subscription's dates are untouched, so a trial that ended meanwhile
 * comes back in grace or read-only. Revoked grants and invitations stay revoked.
 */
export async function reopenOrganisation(
  ctx: AuthzCtx,
  deps: Pick<ClosureDeps, "database" | "clock"> = {},
): Promise<{ status: "trialing" | "active" | "read_only" }> {
  authorize(ctx, "org.close");
  const now = (deps.clock ?? systemClock).now();
  return withTenant(
    ctx,
    async (tx) => {
      const subscription = await subscriptionFor(tx, ctx.orgId, "update");
      if (!subscription) throw new Error("organisation has no subscription");
      if (
        subscription.storedStatus !== "closed" ||
        !subscription.purgeAfter ||
        subscription.purgedAt
      ) {
        throw new AppError("INVALID_TRANSITION", "This organisation isn't closed.");
      }
      if (now.getTime() >= subscription.purgeAfter.getTime()) {
        throw new AppError(
          "INVALID_TRANSITION",
          "The retention window has ended, so this organisation can't be reopened.",
        );
      }
      const restored = subscription.statusBeforeClosure ?? "active";
      await tx
        .update(subscriptions)
        .set({
          status: restored,
          statusBeforeClosure: null,
          closedAt: null,
          closedBy: null,
          purgeAfter: null,
          updatedAt: now,
        })
        .where(eq(subscriptions.orgId, ctx.orgId));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "org.reopened",
        entity: { type: "organization", id: ctx.orgId },
        before: { status: "closed", purgeAfter: subscription.purgeAfter.toISOString() },
        after: { status: restored },
      });
      return { status: restored };
    },
    deps.database ?? db(),
  );
}
