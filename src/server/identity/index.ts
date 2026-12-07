import "server-only";
import { db } from "../db/client";
import { env } from "../env";
import { mfaStatus } from "./mfa";

/** What pages, actions and route handlers may use from identity (ARCHITECTURE.md). */
export { auth } from "./auth";
export { signUpOwner, signUpOwnerSchema, type SignUpOwnerInput } from "./sign-up";
export { minimumPasswordLength, PASSWORD_MAX_LENGTH } from "./password";
export {
  pendingResetEmail,
  pendingVerificationEmail,
  rememberPendingReset,
  rememberPendingVerification,
} from "./pending-verification";
export {
  currentSession,
  endSession,
  listUserSessions,
  requestClientIp,
  type SessionSummary,
} from "./sessions";
export { withRetryAfter } from "./http";
export {
  getCtx,
  getPageCtx,
  getPageMember,
  getPageUser,
  getPortalCtx,
  getSessionUser,
} from "./get-ctx";
export type { Ctx } from "./ctx";
export { authorize, type Access, type Resource } from "./authorize";
export { PERMISSIONS, roleAllows, assignableRoles, type Permission } from "./permissions";
export {
  acceptInvitation,
  acceptInvitationSchema,
  invitationIdSchema,
  inviteStaff,
  inviteStaffSchema,
  listStaff,
  readInvitation,
  resendInvitation,
  revokeInvitation,
  type InvitationPreview,
  type PendingInvitation,
  type StaffMember,
} from "./invitations";
export { landingPath, type UserMembership } from "./memberships";
export { totpSetupFromUri, type TotpSetup } from "./totp-setup";

/** Whether the user has TOTP on, and whether their roles require it (AC6). */
export async function userMfaStatus(userId: string) {
  return mfaStatus(db(), userId);
}

export {
  changeMemberRole,
  changeMemberRoleSchema,
  revokeMember,
  revokeMemberSchema,
  switchActiveRole,
  switchActiveRoleSchema,
} from "./members";

/** How long a verification or reset code is valid, for the pages that mention it. */
export function otpValidMinutes(): number {
  return env().OTP_VALID_MINUTES;
}
