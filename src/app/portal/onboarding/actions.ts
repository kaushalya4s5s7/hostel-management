"use server";

import { action, type Result } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import {
  confirmUpload,
  confirmUploadSchema,
  requestUpload,
  requestUploadSchema,
  saveOnboardingSchema,
  saveOnboardingStep,
  updateOwnProfile,
  updateOwnProfileSchema,
  type UploadTicket,
} from "@/server/residents";

/*
 * The resident's own actions (doc 03 §3.3: `completeOnboarding`, `updateResident` for self,
 * `requestUpload`/`confirmUpload`). The organisation comes from the resident's membership
 * (getPortalCtx); every service call is checked against that resident's own record.
 */

const save = action(saveOnboardingSchema, async (input) =>
  saveOnboardingStep(await getPortalCtx(), input),
);
const profile = action(updateOwnProfileSchema, async (input) =>
  updateOwnProfile(await getPortalCtx(), input),
);
const upload = action(requestUploadSchema, async (input) =>
  requestUpload(await getPortalCtx(), input),
);
const confirm = action(confirmUploadSchema, async (input) =>
  confirmUpload(await getPortalCtx(), input),
);

/** `completeOnboarding`: saves one step; errors `VALIDATION_FAILED`, `INVALID_TRANSITION`. */
export async function saveOnboardingStepAction(
  input: unknown,
): Promise<Result<{ residentId: string; stepsDone: number; status: string }>> {
  return save(input);
}

/** `updateResident` for the resident themselves: phone and emergency contact only. */
export async function updateOwnProfileAction(
  input: unknown,
): Promise<Result<{ residentId: string }>> {
  return profile(input);
}

/** `requestUpload` for the resident's own record. */
export async function requestOwnUploadAction(input: unknown): Promise<Result<UploadTicket>> {
  return upload(input);
}

/** `confirmUpload` for the resident's own record. */
export async function confirmOwnUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return confirm(input);
}
