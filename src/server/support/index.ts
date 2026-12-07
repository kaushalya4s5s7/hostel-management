import "server-only";
import { env } from "../env";

/** What pages and actions may use from support (ARCHITECTURE.md). */
export {
  caseIdSchema,
  getCase,
  getPlatformCase,
  listCases,
  listPlatformCases,
  openCase,
  openCaseSchema,
  platformListSchema,
  platformReply,
  platformReplySchema,
  replySchema,
  replyToCase,
  setCaseStatus,
  setCaseStatusSchema,
  type CaseDetail,
  type CaseMessage,
  type CaseStatus,
  type CaseSummary,
  type PlatformCaseRow,
} from "./cases";
export {
  grantSupportAccess,
  grantSupportAccessSchema,
  listActiveGrants,
  recordSupportAccess,
  revokeSupportAccess,
  revokeSupportAccessSchema,
  type GrantView,
} from "./access";

/** `SUPPORT_ACCESS_MAX_HOURS`, for the grant form. */
export function supportAccessMaxHours(): number {
  return env().SUPPORT_ACCESS_MAX_HOURS;
}
