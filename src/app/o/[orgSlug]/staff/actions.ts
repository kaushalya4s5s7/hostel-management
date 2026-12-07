"use server";

import { z } from "zod";
import type { OrgRole } from "@/lib/roles";
import { action, type Result } from "@/server/errors";
import {
  changeMemberRole,
  changeMemberRoleSchema,
  getCtx,
  invitationIdSchema,
  inviteStaff,
  inviteStaffSchema,
  resendInvitation,
  revokeInvitation,
  revokeMember,
  revokeMemberSchema,
  setMemberProperties,
  setMemberPropertiesSchema,
} from "@/server/identity";

/*
 * Staff invitations and member management (doc 03 §3.3, `staff.manage`). Every action resolves the context from the
 * organisation slug first; the service authorises (FORBIDDEN, ROLE_NOT_ASSIGNABLE) and scopes.
 */

const orgSlug = z.string().max(64);

const invite = action(inviteStaffSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const { mailed } = await inviteStaff(await getCtx(orgSlug), input);
  return { mailed };
});

const resend = action(invitationIdSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  resendInvitation(await getCtx(orgSlug), input),
);

const revoke = action(invitationIdSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  await revokeInvitation(await getCtx(orgSlug), input);
  return { revoked: true };
});

/** `inviteStaff`: errors `ALREADY_MEMBER`, `ROLE_NOT_ASSIGNABLE`, `FORBIDDEN`. */
export async function inviteStaffAction(input: unknown): Promise<Result<{ mailed: boolean }>> {
  return invite(input);
}

/** Re-send a pending invitation with a new link (the old one stops working). */
export async function resendInvitationAction(input: unknown): Promise<Result<{ mailed: boolean }>> {
  return resend(input);
}

/** Revoke a pending invitation. */
export async function revokeInvitationAction(
  input: unknown,
): Promise<Result<{ revoked: boolean }>> {
  return revoke(input);
}

const changeRole = action(
  changeMemberRoleSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => {
    const { role } = await changeMemberRole(await getCtx(orgSlug), input);
    return { role };
  },
);

const revokeOne = action(revokeMemberSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  revokeMember(await getCtx(orgSlug), input),
);

/** `changeMemberRole`: errors `LAST_OWNER`, `ROLE_NOT_ASSIGNABLE`, `ALREADY_MEMBER`, `FORBIDDEN`. */
export async function changeMemberRoleAction(input: unknown): Promise<Result<{ role: OrgRole }>> {
  return changeRole(input);
}

/** `revokeMember`: ends every session of that person (ADR-021); errors `LAST_OWNER`, `FORBIDDEN`. */
export async function revokeMemberAction(
  input: unknown,
): Promise<Result<{ sessionsEnded: number }>> {
  return revokeOne(input);
}

const setScope = action(
  setMemberPropertiesSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => setMemberProperties(await getCtx(orgSlug), input),
);

/** `setMemberProperties`: a staff member's scope; errors `NOT_FOUND` (foreign property), `FORBIDDEN`. */
export async function setMemberPropertiesAction(
  input: unknown,
): Promise<Result<{ allProperties: boolean; propertyIds: string[] }>> {
  return setScope(input);
}
