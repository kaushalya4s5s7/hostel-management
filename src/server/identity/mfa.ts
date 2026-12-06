import "server-only";
import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { platformRoles, user } from "../db/schema";

/**
 * Whether the 8-character password minimum applies (ADR-004): the user has enrolled TOTP or
 * holds a platform role. Read from global tables only, outside any tenant.
 *
 * Organisation roles that require MFA (owner, admin) count too, but memberships sit behind RLS
 * per organisation and a reset knows no organisation: until a cross-organisation lookup exists
 * (ticket 04), a reset by an owner who has not enrolled TOTP yet needs 15 characters. That is
 * stricter than the policy, never looser; `signUpOwner` knows the role and applies 8.
 */
export async function userHasMfa(database: Database, userId: string): Promise<boolean> {
  const [row] = await database
    .select({ twoFactorEnabled: user.twoFactorEnabled, platformRole: platformRoles.role })
    .from(user)
    .leftJoin(platformRoles, eq(platformRoles.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1);
  return Boolean(row?.twoFactorEnabled) || Boolean(row?.platformRole);
}
