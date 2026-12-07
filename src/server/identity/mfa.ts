import "server-only";
import { and, eq, exists, inArray, or, type SQL } from "drizzle-orm";
import { MFA_REQUIRED_ORG_ROLES, ORG_ROLES, type OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import type { Database } from "../db/client";
import { memberships, organizations, platformRoles, user } from "../db/schema";
import { withTenant, withUser, type Transaction } from "../db/tenant";
import { requestLogger, type Logger } from "../logger";
import { userMemberships } from "./memberships";

/**
 * Whether TOTP is mandatory for a user (ADR-004, ADR-021, AC6): they hold a platform role, or
 * an active owner or admin membership in an organisation that isn't the demo. A SQL condition
 * for a query inside withUser(), which may read the user's own memberships across organisations
 * (ADR-005 amendment); getCtx folds it into its one membership query.
 */
export function mfaRequiredCondition(tx: Transaction, userId: string): SQL {
  return or(
    exists(
      tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(
          and(
            eq(memberships.userId, userId),
            eq(memberships.status, "active"),
            inArray(memberships.role, [...MFA_REQUIRED_ORG_ROLES]),
            eq(organizations.isDemo, false),
          ),
        ),
    ),
    exists(
      tx
        .select({ userId: platformRoles.userId })
        .from(platformRoles)
        .where(eq(platformRoles.userId, userId)),
    ),
  )!;
}

/** The user's TOTP state: enrolled, and whether their roles make it mandatory. One query. */
export async function mfaStatus(
  database: Database,
  userId: string,
): Promise<{ enabled: boolean; required: boolean }> {
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({ enabled: user.twoFactorEnabled, required: mfaRequiredCondition(tx, userId) })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1),
    database,
  );
  return { enabled: Boolean(row?.enabled), required: Boolean(row?.required) };
}

/**
 * Whether the 8-character password minimum applies (ADR-004, A8): the user has enrolled TOTP,
 * or must (platform role, or owner/admin outside the demo).
 */
export async function userHasMfa(database: Database, userId: string): Promise<boolean> {
  const { enabled, required } = await mfaStatus(database, userId);
  return enabled || required;
}

export type MfaAuditAction = "mfa.enabled" | "mfa.disabled";

/**
 * Audits a change of the user's TOTP (AC20). MFA belongs to the user, not to an organisation,
 * so the event is written once **in each organisation where the user has an active
 * membership**, acting in their highest role there, each row in that organisation's own
 * withTenant transaction (RLS admits nothing else). Every organisation that trusts this user
 * sees the change in its own activity log; a user with no active membership gets the log line
 * only. Nothing secret goes in: the entity is the user, with no before/after.
 *
 * The change itself is Better Auth's write, committed before this runs (the library owns the
 * `two_factor` table and its transaction), so these rows follow it rather than share its
 * transaction: a crash in between loses the rows, never the reverse. A failure is logged as
 * `audit.write_failed` and does not undo the change.
 */
export async function recordMfaChange(
  database: Database,
  userId: string,
  action: MfaAuditAction,
  logger?: Logger,
): Promise<void> {
  const log = await requestLogger(logger);
  try {
    const highest = new Map<string, OrgRole>();
    for (const membership of await userMemberships(database, userId)) {
      const current = highest.get(membership.orgId);
      if (!current || ORG_ROLES.indexOf(membership.role) < ORG_ROLES.indexOf(current)) {
        highest.set(membership.orgId, membership.role);
      }
    }
    for (const [orgId, role] of highest) {
      await withTenant(
        { orgId },
        (tx) =>
          recordAudit(tx, {
            orgId,
            actor: { userId, role },
            action,
            entity: { type: "user", id: userId },
          }),
        database,
      );
    }
    log.info({ reason: `auth.${action.replace(".", "_")}`, userId }, "two-step sign-in changed");
  } catch (error) {
    log.error(
      { reason: "audit.write_failed", action, userId, error: (error as Error).name },
      "could not audit a two-step sign-in change",
    );
  }
}
