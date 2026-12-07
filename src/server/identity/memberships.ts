import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { memberships, organizations, session, subscriptions } from "../db/schema";
import { withUser } from "../db/tenant";
import { AppError } from "../errors";

/** One of the user's active roles, with its organisation. */
export interface UserMembership {
  membershipId: string;
  orgId: string;
  orgSlug: string;
  orgName: string;
  isDemo: boolean;
  role: OrgRole;
  /** The organisation is closed (subscriptions part 2): only its owners can still enter it. */
  orgClosed?: boolean;
}

/**
 * Every active membership of the user, across organisations (organisation picker, landing).
 * Read through withUser(): RLS admits only this user's rows (ADR-005 amendment).
 */
export async function userMemberships(
  database: Database,
  userId: string,
): Promise<UserMembership[]> {
  const rows = await withUser(
    userId,
    (tx) =>
      tx
        .select({
          membershipId: memberships.id,
          orgId: organizations.id,
          orgSlug: organizations.slug,
          orgName: organizations.name,
          isDemo: organizations.isDemo,
          role: memberships.role,
          orgClosed: sql<boolean>`coalesce(${subscriptions.status} = 'closed', false)`,
        })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .leftJoin(subscriptions, eq(subscriptions.orgId, memberships.orgId))
        .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"))),
    database,
  );
  return rows.sort(
    (a, b) =>
      a.orgName.localeCompare(b.orgName, "en-IN") ||
      ORG_ROLES.indexOf(a.role) - ORG_ROLES.indexOf(b.role),
  );
}

/**
 * The user's highest active role in each organisation where they hold one (orgId → role), for
 * auditing an event that belongs to the user rather than to one organisation (MFA changes,
 * sessions they end): every organisation that trusts the user sees it in its own log.
 */
export async function highestRolePerOrg(
  database: Database,
  userId: string,
): Promise<Map<string, OrgRole>> {
  const highest = new Map<string, OrgRole>();
  for (const membership of await userMemberships(database, userId)) {
    const current = highest.get(membership.orgId);
    if (!current || ORG_ROLES.indexOf(membership.role) < ORG_ROLES.indexOf(current)) {
      highest.set(membership.orgId, membership.role);
    }
  }
  return highest;
}

/**
 * Where a signed-in user starts (spec "Roles and routes"): the organisation, when they work in
 * exactly one; the resident portal, when they are only a resident; otherwise the organisation
 * picker (several organisations, or none).
 */
export function landingPath(list: readonly UserMembership[]): string {
  const staff = list.filter((m) => m.role !== "resident");
  const staffOrgs = new Set(staff.map((m) => m.orgSlug));
  // A closed organisation admits only its owners: to anyone else the picker says "Closed".
  if (staffOrgs.size === 1 && staff.some((m) => !m.orgClosed || m.role === "owner")) {
    return `/o/${[...staffOrgs][0]}`;
  }
  if (staffOrgs.size === 0 && list.some((m) => m.role === "resident")) return "/portal";
  return "/orgs";
}

/**
 * Store which of the user's roles this session acts in (the mechanism behind
 * `switchActiveRole`, ticket 08, which adds the action and its audit row). The membership must
 * be the user's own and active, and the session the user's own: otherwise NOT_FOUND.
 * Returns the membership, so the caller can audit in its organisation.
 */
export async function setActiveMembership(
  database: Database,
  input: { sessionId: string; userId: string; membershipId: string },
): Promise<UserMembership> {
  const chosen = (await userMemberships(database, input.userId)).find(
    (m) => m.membershipId === input.membershipId,
  );
  if (!chosen) throw new AppError("NOT_FOUND", "We couldn't find that role.");
  const updated = await database
    .update(session)
    .set({ activeMembershipId: chosen.membershipId })
    .where(and(eq(session.id, input.sessionId), eq(session.userId, input.userId)))
    .returning({ id: session.id });
  if (updated.length === 0) throw new AppError("NOT_FOUND", "We couldn't find that session.");
  return chosen;
}
