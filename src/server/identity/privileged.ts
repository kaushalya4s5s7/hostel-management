import "server-only";
import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { MFA_REQUIRED_ORG_ROLES, type OrgRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { memberships, platformRoles, session, user } from "../db/schema";
import { withUser, type Transaction } from "../db/tenant";

/** Whether holding `role` puts a user's sessions under the privileged cap (doc 02 §2.8). */
export function isPrivilegedRole(role: OrgRole): boolean {
  return MFA_REQUIRED_ORG_ROLES.includes(role);
}

/**
 * Caps every session of `userId` at `hours` after its creation, like a privileged sign-in
 * (KD6): for a user who becomes owner or admin while signed in (invitation acceptance, role
 * change). Never extends a cap a session already has; a session older than the cap ends on its
 * next request (the auth hooks enforce `absolute_expires_at`). Runs in the caller's transaction
 * (the session table is global, outside RLS).
 */
export async function capPrivilegedSessions(
  tx: Transaction,
  userId: string,
  hours: number,
): Promise<void> {
  await tx
    .update(session)
    .set({
      absoluteExpiresAt: sql`least(coalesce(${session.absoluteExpiresAt}, 'infinity'),
        ${session.createdAt} + make_interval(hours => ${hours}))`,
    })
    .where(eq(session.userId, userId));
}

/**
 * Whether a user's sessions are capped at PRIVILEGED_SESSION_HOURS (doc 02 §2.8): they hold
 * an active owner or admin membership in any organisation (the demo included: the cap is about
 * shared office devices, not MFA), or a platform role. One query through withUser(), which may
 * read only this user's own memberships across organisations (ADR-005 amendment); RLS is never
 * bypassed.
 */
export async function isPrivilegedUser(database: Database, userId: string): Promise<boolean> {
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({
          platformRole: platformRoles.role,
          privileged: exists(
            tx
              .select({ id: memberships.id })
              .from(memberships)
              .where(
                and(
                  eq(memberships.userId, userId),
                  eq(memberships.status, "active"),
                  inArray(memberships.role, [...MFA_REQUIRED_ORG_ROLES]),
                ),
              ),
          ),
        })
        .from(user)
        .leftJoin(platformRoles, eq(platformRoles.userId, user.id))
        .where(eq(user.id, userId))
        .limit(1),
    database,
  );
  return Boolean(row?.platformRole) || Boolean(row?.privileged);
}
