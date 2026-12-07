"use server";

import { action, type Result } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import {
  submitNotice,
  submitNoticeSchema,
  withdrawNotice,
  withdrawNoticeSchema,
  type SubmittedNotice,
  type WithdrawnNotice,
} from "@/server/settlement";

/*
 * The resident's checkout actions (doc 03 §3.3: `submitNotice` for the resident themself,
 * `withdrawNotice`). The organisation comes from the resident's membership (getPortalCtx); the
 * stay is always the resident's own current one, never a client-supplied id.
 */

const give = action(submitNoticeSchema.omit({ stayId: true }), async (input) =>
  submitNotice(await getPortalCtx(), input),
);

/**
 * `submitNotice` for the signed-in resident's own stay: errors `VALIDATION_FAILED`,
 * `INVALID_TRANSITION`, `NOTICE_EXISTS`, `ORG_READ_ONLY`.
 */
export async function giveNoticeAction(input: unknown): Promise<Result<SubmittedNotice>> {
  return give(input);
}

const withdraw = action(withdrawNoticeSchema, async (input) =>
  withdrawNotice(await getPortalCtx(), input),
);

/** `withdrawNotice` for a notice the resident gave themselves. */
export async function withdrawOwnNoticeAction(input: unknown): Promise<Result<WithdrawnNotice>> {
  return withdraw(input);
}
