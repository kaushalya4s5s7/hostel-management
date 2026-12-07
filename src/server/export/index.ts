import "server-only";
import { env } from "../env";

/** What pages, actions and routes may use from the organisation export (ARCHITECTURE.md). */
export {
  exportDownload,
  exportFileName,
  generateOrgExport,
  listOrgExports,
  requestOrgExport,
  DOWNLOAD_LINK_SECONDS,
  type ExportCtx,
  type ExportStatus,
  type ExportSummary,
  type RequestedExport,
} from "./service";

/** `ORG_EXPORT_KEEP_DAYS` and `ORG_EXPORT_MAX_PER_DAY`, for the Account & data page's text. */
export function orgExportSettings(): { keepDays: number; maxPerDay: number } {
  const { ORG_EXPORT_KEEP_DAYS, ORG_EXPORT_MAX_PER_DAY } = env();
  return { keepDays: ORG_EXPORT_KEEP_DAYS, maxPerDay: ORG_EXPORT_MAX_PER_DAY };
}
