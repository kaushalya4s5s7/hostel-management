"use server";

import { action, type Result } from "@/server/errors";
import { rememberPendingVerification, signUpOwner, signUpOwnerSchema } from "@/server/identity";

const run = action(signUpOwnerSchema, async (input) => {
  const { email } = await signUpOwner(input);
  await rememberPendingVerification(email);
  return { email };
});

/** `signUpOwner` (doc 03 §3.3): public. Errors `EMAIL_TAKEN`, `WEAK_PASSWORD`, `VALIDATION_FAILED`. */
export async function signUpOwnerAction(input: unknown): Promise<Result<{ email: string }>> {
  return run(input);
}
