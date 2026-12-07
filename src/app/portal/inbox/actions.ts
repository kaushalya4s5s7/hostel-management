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
import { getPortalCtx } from "@/server/identity";

/** The resident's inbox actions: their own notifications in their organisation (self). */

const markRead = action(
  z.union([
    z.strictObject({ ids: z.array(z.string().max(64)).min(1).max(100) }),
    z.strictObject({ all: z.literal(true) }),
  ]),
  async (input) =>
    markNotificationsRead(await getPortalCtx(), markNotificationsReadSchema.parse(input)),
);

/** `markNotificationsRead` for a resident: `ids` (1 to 100) or `all`. */
export async function markPortalNotificationsReadAction(
  input: unknown,
): Promise<Result<{ marked: number }>> {
  return markRead(input);
}

const setPreference = action(setNotificationPreferenceSchema, async (input) =>
  setNotificationPreference(await getPortalCtx(), input),
);

/** `setNotificationPreference` for a resident: errors `CANNOT_DISABLE_ESSENTIAL`, `VALIDATION_FAILED`. */
export async function setPortalNotificationPreferenceAction(
  input: unknown,
): Promise<Result<PreferenceChange>> {
  return setPreference(input);
}
