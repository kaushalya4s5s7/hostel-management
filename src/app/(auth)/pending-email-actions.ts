"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { rememberPendingReset, rememberPendingVerification } from "@/server/identity";

const input = z.strictObject({ email: z.email() });

const verification = action(input, async ({ email }) => {
  await rememberPendingVerification(email);
  return null;
});
const reset = action(input, async ({ email }) => {
  await rememberPendingReset(email);
  return null;
});

/**
 * Pre-fill for `/verify-email` after a sign-in refused as unverified: a page-scoped httpOnly
 * cookie, so the address stays out of the URL. Sets nothing else; the code is still needed.
 */
export async function rememberPendingVerificationAction(value: unknown): Promise<Result<null>> {
  return verification(value);
}

/** Pre-fill for `/reset-password` after a reset request (same cookie pattern). */
export async function rememberPendingResetAction(value: unknown): Promise<Result<null>> {
  return reset(value);
}
