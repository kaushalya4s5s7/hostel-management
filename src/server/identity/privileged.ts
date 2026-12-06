import "server-only";
import { and, eq, exists, inArray } from "drizzle-orm";
import { MFA_REQUIRED_ORG_ROLES } from "@/lib/roles";
import type { Database } from "../db/client";
import { memberships, platformRoles, user } from "../db/schema";
import { withUser } from "../db/tenant";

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
