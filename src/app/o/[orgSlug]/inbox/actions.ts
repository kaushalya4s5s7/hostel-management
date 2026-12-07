"use server";

import { z } from "zod";
import {
  markNotificationsRead,
  markNotificationsReadSchema,
  setNotificationPreference,
  setNotificationPreferenceSchema,
  type PreferenceChange,
} from "@/server/communications";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";

/** The staff inbox actions (self: any member, in their own inbox of this organisation). */

const orgSlug = z.string().max(64);

const markRead = action(
  z.union([
    z.strictObject({ orgSlug, ids: z.array(z.string().max(64)).min(1).max(100) }),
    z.strictObject({ orgSlug, all: z.literal(true) }),
  ]),
  async ({ orgSlug, ...input }) =>
    markNotificationsRead(await getCtx(orgSlug), markNotificationsReadSchema.parse(input)),
);

/** `markNotificationsRead`: `ids` (1 to 100) or `all`; `NOT_FOUND` for an id that isn't theirs. */
export async function markNotificationsReadAction(
  input: unknown,
): Promise<Result<{ marked: number }>> {
  return markRead(input);
}

const setPreference = action(
  setNotificationPreferenceSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => setNotificationPreference(await getCtx(orgSlug), input),
);

/**
 * `setNotificationPreference` (self, this organisation): errors `CANNOT_DISABLE_ESSENTIAL`,
 * `VALIDATION_FAILED` (unknown kind or channel, or a channel not offered). Audited.
 */
export async function setNotificationPreferenceAction(
  input: unknown,
): Promise<Result<PreferenceChange>> {
  return setPreference(input);
}
