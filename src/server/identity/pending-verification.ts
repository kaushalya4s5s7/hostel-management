import "server-only";
import { cookies } from "next/headers";
import { env } from "../env";
import { normalizeEmail } from "./email";

/**
 * Which email `/verify-email` (or `/reset-password`) is for, remembered in a short-lived
 * httpOnly cookie scoped to that page, so the address stays out of URLs (and access logs). It
 * only pre-fills the form: verifying or resetting still needs the code from that inbox.
 */
const MAX_AGE_SECONDS = 60 * 60;
const PAGES = {
  verification: { cookie: "hm_pending_verification", path: "/verify-email" },
  reset: { cookie: "hm_pending_reset", path: "/reset-password" },
} as const;
type Purpose = keyof typeof PAGES;

async function remember(purpose: Purpose, email: string): Promise<void> {
  const { cookie, path } = PAGES[purpose];
  (await cookies()).set(cookie, normalizeEmail(email), {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_ENV === "production",
    path,
    maxAge: MAX_AGE_SECONDS,
  });
}

async function recall(purpose: Purpose): Promise<string | null> {
  const value = (await cookies()).get(PAGES[purpose].cookie)?.value;
  return value ? normalizeEmail(value) : null;
}

export async function rememberPendingVerification(email: string): Promise<void> {
  await remember("verification", email);
}

export async function pendingVerificationEmail(): Promise<string | null> {
  return recall("verification");
}

export async function rememberPendingReset(email: string): Promise<void> {
  await remember("reset", email);
}

export async function pendingResetEmail(): Promise<string | null> {
  return recall("reset");
}
