import "server-only";
import type { OrgRole } from "@/lib/roles";
import type { AuthzCtx } from "../identity/authorize";

/** A staff context for a demo account (the seed has no session): all properties, active org. */
export function newStaffCtxFor(
  orgId: string,
  role: OrgRole,
  accounts: { role: OrgRole; userId: string }[],
  members: { id: string; userId: string; role: OrgRole }[],
): AuthzCtx | null {
  const account = accounts.find((a) => a.role === role);
  const member = members.find((m) => m.userId === account?.userId && m.role === role);
  if (!account || !member) return null;
  return {
    userId: account.userId,
    orgId,
    role,
    membershipId: member.id,
    propertyScope: "all",
    subscriptionStatus: "active",
  };
}
