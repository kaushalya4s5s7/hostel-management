import "server-only";
import { db } from "../db/client";
import { env } from "../env";
import { isDemoAccount } from "./demo";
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
  accountSessionScope,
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
// feature 8 (maintenance)
export { getPortalRouteCtx } from "./get-ctx";
export { getPlatformCtx, getPlatformPageCtx } from "./get-ctx";
export { authorizePlatform, platformActorRole, type PlatformCtx } from "./platform";
export { platformAllows, SUPPORT_VIEW_PERMISSIONS } from "./permissions";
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
  setMemberProperties,
  setMemberPropertiesSchema,
  switchActiveRole,
  switchActiveRoleSchema,
} from "./members";

/** Whether the user is a shared demo account (ADR-021): no password or two-step changes. */
export async function userIsDemoAccount(userId: string): Promise<boolean> {
  return isDemoAccount(db(), userId);
}

/** Whether the sign-in page offers "Try the demo as …" (DEMO_MODE, AC18). */
export function demoModeEnabled(): boolean {
  return env().DEMO_MODE;
}

export { DEMO_ROLES } from "./demo";

/** How long a verification or reset code is valid, for the pages that mention it. */
export function otpValidMinutes(): number {
  return env().OTP_VALID_MINUTES;
}
