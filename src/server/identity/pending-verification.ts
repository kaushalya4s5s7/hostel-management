import "server-only";
import { cookies } from "next/headers";
import { env } from "../env";
import { normalizeEmail } from "./email";

/**
 * Which email `/verify-email` is for, remembered in a short-lived httpOnly cookie after
 * sign-up, so the address stays out of URLs (and access logs). It only pre-fills the form:
 * verifying still needs the code from that inbox.
 */
const COOKIE = "hm_pending_verification";
const MAX_AGE_SECONDS = 60 * 60;

export async function rememberPendingVerification(email: string): Promise<void> {
  (await cookies()).set(COOKIE, normalizeEmail(email), {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_ENV === "production",
    path: "/verify-email",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function pendingVerificationEmail(): Promise<string | null> {
  const value = (await cookies()).get(COOKIE)?.value;
  return value ? normalizeEmail(value) : null;
}
