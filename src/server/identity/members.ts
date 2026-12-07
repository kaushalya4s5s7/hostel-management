import "server-only";
import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import { membershipProperties, memberships, properties, session } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env, type Env } from "../env";
import { AppError } from "../errors";
import { requestLogger, type Logger } from "../logger";
import { authorize, type AuthzCtx } from "./authorize";
import { assignableRoles } from "./permissions";
import { capPrivilegedSessions, isPrivilegedRole } from "./privileged";

/*
 * Member management (F14.2, doc 03 §3.3, spec identity-and-access "Staff"): change a member's
 * role, revoke a member, switch the caller's own active role.
 *
 * Changes to a membership serialise on the organisation's active owner rows: every change
 * first locks them (`SELECT … FOR UPDATE`, in id order), so two owners demoting or revoking
 * each other at the same moment run one after the other, and the second sees the first's
 * result (READ COMMITTED re-reads a locked row after the wait): an organisation always keeps an
 * active owner (`LAST_OWNER`).
 */

export interface MemberDeps {
  database?: Database;
  clock?: Clock;
  logger?: Logger;
  limits?: Pick<Env, "PRIVILEGED_SESSION_HOURS">;
}

const REASON_MAX = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MESSAGES = {
  NOT_FOUND: "We couldn't find that member. They may have been revoked already.",
  FORBIDDEN: "Your role doesn't allow this.",
  ROLE_NOT_ASSIGNABLE: "You can't give this role.",
  ALREADY_MEMBER: "This person already has this role here.",
  LAST_OWNER: "An organisation needs at least one owner. Make someone else an owner first.",
  ROLE_NOT_FOUND: "We couldn't find that role.",
  PROPERTY_NOT_FOUND: "We couldn't find one of those properties.",
} as const;

export const changeMemberRoleSchema = z.strictObject({
  membershipId: z.string().max(64),
  role: z.enum(ORG_ROLES, { error: "Choose a role." }),
});

export const revokeMemberSchema = z.strictObject({
  membershipId: z.string().max(64),
  reason: z
    .string({ error: "Give a reason." })
    .trim()
    .min(1, "Give a reason.")
    .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
});

export const setMemberPropertiesSchema = z.strictObject({
  membershipId: z.string().max(64),
  allProperties: z.boolean(),
  propertyIds: z.array(z.string().max(64)).max(200).default([]),
});

export const switchActiveRoleSchema = z.strictObject({ membershipId: z.string().max(64) });

function resolve(deps: MemberDeps) {
  return {
    database: deps.database ?? db(),
    clock: deps.clock ?? systemClock,
    hours: (deps.limits ?? env()).PRIVILEGED_SESSION_HOURS,
  };
}

interface Target {
  id: string;
  userId: string;
  role: OrgRole;
}

/**
 * Locks what a membership change depends on and reads it under the lock: the organisation's
 * active owner rows, the caller's own membership and the target, all in **one** statement in
 * id order. Separate statements deadlock: a row locked by a waiting `FOR UPDATE` that then
 * fails its re-check (an owner just demoted) stays locked, out of order with the next
 * statement's locks (seen in the concurrency test). Returns the target (active, staff, this
 * organisation) and the number of active owners. The caller's own role is re-read too: a caller
 * demoted or revoked a moment ago no longer acts with their old role (`FORBIDDEN`).
 */
async function lockForChange(
  tx: Transaction,
  ctx: AuthzCtx,
  membershipId: string,
): Promise<{ target: Target; owners: number }> {
  if (!UUID.test(membershipId)) throw new AppError("NOT_FOUND", MESSAGES.NOT_FOUND);
  const rows = await tx
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      status: memberships.status,
    })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, ctx.orgId),
        or(
          and(eq(memberships.role, "owner"), eq(memberships.status, "active")),
          inArray(memberships.id, [ctx.membershipId, membershipId]),
        ),
      ),
    )
    .orderBy(asc(memberships.id))
    .for("update");

  const caller = rows.find((row) => row.id === ctx.membershipId);
  if (!caller || caller.status !== "active" || caller.role !== ctx.role) {
    throw new AppError("FORBIDDEN", MESSAGES.FORBIDDEN);
  }
  const target = rows.find(
    (row) =>
      row.id === membershipId &&
      row.status === "active" &&
      // Residents are managed with their stays (feature 3), not on the Staff page.
      row.role !== "resident",
  );
  if (!target) throw new AppError("NOT_FOUND", MESSAGES.NOT_FOUND);
  // An admin can't act on an owner (nor anyone on a role above their own ceiling).
  if (!assignableRoles(ctx.role).includes(target.role)) {
    throw new AppError("FORBIDDEN", MESSAGES.FORBIDDEN);
  }
  const owners = rows.filter((row) => row.role === "owner" && row.status === "active").length;
  return { target, owners };
}

function guardLastOwner(target: Target, owners: number): void {
  if (target.role === "owner" && owners <= 1) {
    throw new AppError("LAST_OWNER", MESSAGES.LAST_OWNER);
  }
}

/**
 * `changeMemberRole(membershipId, role)` (`staff.manage`, AC12): the role must be one the caller
 * may give (`ROLE_NOT_ASSIGNABLE`), the member one the caller may manage (admin on an owner →
 * `FORBIDDEN`); demoting the last active owner → `LAST_OWNER`; a role the person already holds
 * here → `ALREADY_MEMBER`. A promotion to owner or admin caps the person's sessions at
 * `PRIVILEGED_SESSION_HOURS` (KD6). Audited as `membership.role_changed`.
 */
export async function changeMemberRole(
  ctx: AuthzCtx,
  rawInput: z.input<typeof changeMemberRoleSchema>,
  deps: MemberDeps = {},
): Promise<{ membershipId: string; role: OrgRole }> {
  authorize(ctx, "staff.manage");
  const input = changeMemberRoleSchema.parse(rawInput);
  if (!assignableRoles(ctx.role).includes(input.role)) {
    throw new AppError("ROLE_NOT_ASSIGNABLE", MESSAGES.ROLE_NOT_ASSIGNABLE);
  }
  const { database, hours } = resolve(deps);

  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const { target, owners } = await lockForChange(tx, ctx, input.membershipId);
        if (target.role === input.role) return { membershipId: target.id, role: target.role };
        guardLastOwner(target, owners);

        const [duplicate] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.orgId, ctx.orgId),
              eq(memberships.userId, target.userId),
              eq(memberships.role, input.role),
            ),
          );
        // One row per organisation, person and role (a revoked one included).
        if (duplicate) throw new AppError("ALREADY_MEMBER", MESSAGES.ALREADY_MEMBER);

        await tx.update(memberships).set({ role: input.role }).where(eq(memberships.id, target.id));
        if (isPrivilegedRole(input.role) && !isPrivilegedRole(target.role)) {
          await capPrivilegedSessions(tx, target.userId, hours);
        }
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "membership.role_changed",
          entity: { type: "membership", id: target.id },
          before: { role: target.role },
          after: { role: input.role },
        });
        return { membershipId: target.id, role: input.role };
      },
      database,
    );
  } catch (error) {
    // A concurrent change gave the person this role first.
    const cause = (error as { cause?: { code?: string } } | null)?.cause;
    if (cause?.code === "23505") throw new AppError("ALREADY_MEMBER", MESSAGES.ALREADY_MEMBER);
    throw error;
  }
}

/**
 * `revokeMember(membershipId, reason)` (`staff.manage`, AC12, ADR-021): the membership is
 * marked revoked (it stays listed), and **every** session of that person is deleted in the same
 * transaction, so their next request is signed out everywhere; their other organisations work
 * again after they sign in. Same guards as a role change; the last active owner can't be
 * revoked (`LAST_OWNER`). Audited as `membership.revoked` with the reason; the ended sessions
 * are logged as `auth.session_revoked` (user id and count only).
 */
export async function revokeMember(
  ctx: AuthzCtx,
  rawInput: z.input<typeof revokeMemberSchema>,
  deps: MemberDeps = {},
): Promise<{ sessionsEnded: number }> {
  authorize(ctx, "staff.manage");
  const input = revokeMemberSchema.parse(rawInput);
  const { database, clock } = resolve(deps);

  const { userId, sessionsEnded } = await withTenant(
    ctx,
    async (tx) => {
      const { target, owners } = await lockForChange(tx, ctx, input.membershipId);
      guardLastOwner(target, owners);
      await tx
        .update(memberships)
        .set({ status: "revoked", revokedAt: clock.now() })
        .where(eq(memberships.id, target.id));
      const ended = await tx
        .delete(session)
        .where(eq(session.userId, target.userId))
        .returning({ id: session.id });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "membership.revoked",
        entity: { type: "membership", id: target.id },
        reason: input.reason,
        before: { role: target.role, status: "active" },
        after: { status: "revoked", sessionsEnded: ended.length },
      });
      return { userId: target.userId, sessionsEnded: ended.length };
    },
    database,
  );

  (await requestLogger(deps.logger)).info(
    { reason: "auth.session_revoked", userId, sessionsEnded, cause: "member_revoked" },
    "sessions ended: member revoked",
  );
  return { sessionsEnded };
}

/**
 * `switchActiveRole(membershipId)` (AC13): the caller picks which of their own active staff
 * roles in this organisation this session acts in; later requests of this session follow it
 * (getCtx reads `session.active_membership_id`). Any other id (someone else's, another
 * organisation's, revoked, resident, unknown) → `NOT_FOUND`. Audited as
 * `membership.role_switched`.
 */
export async function switchActiveRole(
  ctx: AuthzCtx & { sessionId: string },
  rawInput: z.input<typeof switchActiveRoleSchema>,
  deps: MemberDeps = {},
): Promise<{ role: OrgRole }> {
  const { membershipId } = switchActiveRoleSchema.parse(rawInput);
  if (!UUID.test(membershipId)) throw new AppError("NOT_FOUND", MESSAGES.ROLE_NOT_FOUND);
  const { database } = resolve(deps);

  return withTenant(
    ctx,
    async (tx) => {
      const [chosen] = await tx
        .select({ id: memberships.id, role: memberships.role })
        .from(memberships)
        .where(
          and(
            eq(memberships.id, membershipId),
            eq(memberships.orgId, ctx.orgId),
            eq(memberships.userId, ctx.userId),
            eq(memberships.status, "active"),
            ne(memberships.role, "resident"),
          ),
        );
      if (!chosen) throw new AppError("NOT_FOUND", MESSAGES.ROLE_NOT_FOUND);
      const updated = await tx
        .update(session)
        .set({ activeMembershipId: chosen.id })
        .where(and(eq(session.id, ctx.sessionId), eq(session.userId, ctx.userId)))
        .returning({ id: session.id });
      if (updated.length === 0) throw new AppError("NOT_FOUND", MESSAGES.ROLE_NOT_FOUND);
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "membership.role_switched",
        entity: { type: "membership", id: chosen.id },
        before: { role: ctx.role, membershipId: ctx.membershipId },
        after: { role: chosen.role },
      });
      return { role: chosen.role };
    },
    database,
  );
}

/**
 * `setMemberProperties(membershipId, allProperties, propertyIds)` (`staff.manage`, AC2): the
 * property scope of a staff member: every property, or exactly the listed ones (an empty list:
 * none). Owners and admins always hold every property. A property id of another organisation
 * (or unknown) → `NOT_FOUND` and nothing changes. Same guards as a role change on the target.
 * Audited as `membership.scope_changed` with the before and after scope.
 */
export async function setMemberProperties(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setMemberPropertiesSchema>,
  deps: MemberDeps = {},
): Promise<{ allProperties: boolean; propertyIds: string[] }> {
  authorize(ctx, "staff.manage");
  const input = setMemberPropertiesSchema.parse(rawInput);
  const ids = [...new Set(input.allProperties ? [] : input.propertyIds)].sort();
  if (ids.some((id) => !UUID.test(id)))
    throw new AppError("NOT_FOUND", MESSAGES.PROPERTY_NOT_FOUND);
  const database = deps.database ?? db();

  return withTenant(
    ctx,
    async (tx) => {
      const { target } = await lockForChange(tx, ctx, input.membershipId);
      if (target.role === "owner" || target.role === "admin") {
        throw new AppError("VALIDATION_FAILED", "Owners and admins always have every property.");
      }
      if (ids.length > 0) {
        const found = await tx
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.orgId, ctx.orgId), inArray(properties.id, ids)));
        if (found.length !== ids.length) {
          throw new AppError("NOT_FOUND", MESSAGES.PROPERTY_NOT_FOUND);
        }
      }
      const [current] = await tx
        .select({ allProperties: memberships.allProperties })
        .from(memberships)
        .where(eq(memberships.id, target.id));
      const currentIds = (
        await tx
          .select({ id: membershipProperties.propertyId })
          .from(membershipProperties)
          .where(eq(membershipProperties.membershipId, target.id))
      )
        .map((row) => row.id)
        .sort();

      await tx
        .update(memberships)
        .set({ allProperties: input.allProperties })
        .where(eq(memberships.id, target.id));
      await tx.delete(membershipProperties).where(eq(membershipProperties.membershipId, target.id));
      if (ids.length > 0) {
        await tx
          .insert(membershipProperties)
          .values(
            ids.map((propertyId) => ({ orgId: ctx.orgId, membershipId: target.id, propertyId })),
          );
      }
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "membership.scope_changed",
        entity: { type: "membership", id: target.id },
        before: { allProperties: current?.allProperties ?? false, propertyIds: currentIds },
        after: { allProperties: input.allProperties, propertyIds: ids },
      });
      return { allProperties: input.allProperties, propertyIds: ids };
    },
    database,
  );
}
