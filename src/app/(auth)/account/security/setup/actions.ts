"use server";

import { z } from "zod";
import { action, AppError, type Result } from "@/server/errors";
import { currentSession, totpSetupFromUri, type TotpSetup } from "@/server/identity";

const input = z.strictObject({ totpUri: z.string().min(1).max(512) });

const render = action(input, async ({ totpUri }) => {
  const current = await currentSession();
  if (!current) throw new AppError("UNAUTHENTICATED", "Please sign in to continue.");
  try {
    return await totpSetupFromUri(totpUri);
  } catch {
    throw new AppError("VALIDATION_FAILED", "That set-up key isn't valid. Start again.");
  }
});

/**
 * The QR code (SVG) and manual key for the authenticator URI that `/two-factor/enable` gave the
 * browser (AC6). Rendering only: enrolment itself goes through Better Auth's rate-limited route
 * from the browser, never through a server action (retro R17). Signed-in users only.
 */
export async function totpSetupAction(value: unknown): Promise<Result<TotpSetup>> {
  return render(value);
}
