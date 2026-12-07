"use server";

import { action, type Result } from "@/server/errors";
import {
  acceptInvitation,
  acceptInvitationSchema,
  getSessionUser,
  requestClientIp,
} from "@/server/identity";

/*
 * Our own action, not a Better Auth endpoint (retro R17 is about those): attempts are counted
 * per client address in the database (ticket 03's throttle) by the service itself. The token is never logged.
 */
const accept = action(acceptInvitationSchema, async (input) => {
  const session = await getSessionUser();
  return acceptInvitation(input, {
    userId: session?.userId ?? null,
    // The address the proxy resolved (KD4); one shared bucket if it couldn't.
    client: (await requestClientIp()) ?? "unresolved",
  });
});

/**
 * `acceptInvitation` (doc 03 §3.3): errors `INVITE_INVALID`, `INVITE_EXPIRED`, `INVITE_USED`,
 * `INVITE_EMAIL_MISMATCH`, `EMAIL_TAKEN`, `WEAK_PASSWORD`, `RATE_LIMITED`.
 */
export async function acceptInvitationAction(
  input: unknown,
): Promise<Result<{ orgSlug: string; newAccount: boolean; portal?: true }>> {
  return accept(input);
}
