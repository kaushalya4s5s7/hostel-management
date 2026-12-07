"use server";

import { action, type Result } from "@/server/errors";
import {
  rememberPendingVerification,
  requestClientIp,
  signUpOwner,
  signUpOwnerSchema,
} from "@/server/identity";
import { trialDaysSetting } from "@/server/subscriptions";

const run = action(signUpOwnerSchema, async (input) => {
  const { email } = await signUpOwner(input, {
    clientIp: await requestClientIp(),
    trialDays: trialDaysSetting(),
  });
  await rememberPendingVerification(email);
  return { email };
});

/**
 * `signUpOwner` (doc 03 §3.3): public. Errors `EMAIL_TAKEN`, `WEAK_PASSWORD`,
 * `VALIDATION_FAILED`, `RATE_LIMITED` (sign-ups per client address).
 */
export async function signUpOwnerAction(input: unknown): Promise<Result<{ email: string }>> {
  return run(input);
}
