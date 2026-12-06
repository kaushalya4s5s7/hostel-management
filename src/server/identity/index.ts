import "server-only";
import { env } from "../env";

/** What pages, actions and route handlers may use from identity (ARCHITECTURE.md). */
export { auth } from "./auth";
export { signUpOwner, signUpOwnerSchema, type SignUpOwnerInput } from "./sign-up";
export { minimumPasswordLength, PASSWORD_MAX_LENGTH } from "./password";
export { pendingVerificationEmail, rememberPendingVerification } from "./pending-verification";
export { getCtx, getPageCtx, getPageMember, getPageUser, getPortalCtx } from "./get-ctx";
export type { Ctx } from "./ctx";
export { authorize, type Access, type Resource } from "./authorize";
export { PERMISSIONS, roleAllows, type Permission } from "./permissions";
export { landingPath, type UserMembership } from "./memberships";

/** How long a verification or reset code is valid, for the pages that mention it. */
export function otpValidMinutes(): number {
  return env().OTP_VALID_MINUTES;
}
