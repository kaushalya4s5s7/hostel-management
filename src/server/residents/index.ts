import "server-only";

/** What pages, actions and components may use from residents (ARCHITECTURE.md). */
export {
  createResident,
  createResidentSchema,
  getResident,
  listResidents,
  listResidentsSchema,
  residentIdSchema,
  updateResident,
  updateResidentSchema,
  type ResidentDetail,
  type ResidentPage,
  type ResidentSummary,
  type TimelineEntry,
} from "./residents";
export { PossibleDuplicateError, type DuplicateCandidate } from "./duplicates";
export {
  authorizeDownload,
  confirmUpload,
  confirmUploadSchema,
  KIND_LABELS,
  listDocuments,
  listDocumentsSchema,
  requestUpload,
  requestUploadSchema,
  UPLOAD_KINDS,
  type DocumentSummary,
  type UploadKind,
  type UploadTicket,
} from "./documents";
export { setVerificationStatus, setVerificationStatusSchema } from "./verification";
export { uploadLimitBytes } from "./documents";
export {
  getOwnResident,
  ONBOARDING_STEPS,
  ownResidentId,
  saveOnboardingSchema,
  saveOnboardingStep,
  updateOwnProfile,
  updateOwnProfileSchema,
  type OwnResident,
} from "./onboarding";
export { inviteResident, inviteResidentSchema, type ResidentInvitationMail } from "./invite";
// resident-portal
export { lastStayProperty, type LastProperty } from "./portal-access";
export { ownContactsSchema, ownPropertyContacts, type PropertyContacts } from "./contacts";
export { getPortalHome, ANNOUNCEMENT_LIMIT, type PortalHome } from "./portal-home";
