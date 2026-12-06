import "server-only";
import { env } from "../env";

/** What pages, actions and route handlers may use from identity (ARCHITECTURE.md). */
export { auth } from "./auth";
export { signUpOwner, signUpOwnerSchema, type SignUpOwnerInput } from "./sign-up";
export { minimumPasswordLength, PASSWORD_MAX_LENGTH } from "./password";
export { pendingVerificationEmail, rememberPendingVerification } from "./pending-verification";

/** How long a verification or reset code is valid, for the pages that mention it. */
export function otpValidMinutes(): number {
  return env().OTP_VALID_MINUTES;
}
