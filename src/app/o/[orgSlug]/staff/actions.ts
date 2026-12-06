"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import {
  getCtx,
  invitationIdSchema,
  inviteStaff,
  inviteStaffSchema,
  resendInvitation,
  revokeInvitation,
} from "@/server/identity";

/*
 * Staff invitations (doc 03 §3.3, `staff.manage`). Every action resolves the context from the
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
