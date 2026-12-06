import "server-only";
import { and, eq, exists, inArray } from "drizzle-orm";
import { MFA_REQUIRED_ORG_ROLES } from "@/lib/roles";
import type { Database } from "../db/client";
import { memberships, organizations, platformRoles, user } from "../db/schema";
import { withUser } from "../db/tenant";

/**
 * Whether the 8-character password minimum applies (ADR-004, A8): the user has enrolled TOTP,
 * holds a platform role, or holds a role that requires MFA (owner, admin) in an organisation
 * that isn't the demo (ADR-021 exempts the demo from mandatory MFA). One query through
 * withUser(), which may read the user's own memberships across organisations.
 */
export async function userHasMfa(database: Database, userId: string): Promise<boolean> {
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({
          twoFactorEnabled: user.twoFactorEnabled,
          platformRole: platformRoles.role,
          privileged: exists(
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
        })
        .from(user)
        .leftJoin(platformRoles, eq(platformRoles.userId, user.id))
        .where(eq(user.id, userId))
        .limit(1),
    database,
  );
  return Boolean(row?.twoFactorEnabled) || Boolean(row?.platformRole) || Boolean(row?.privileged);
}
