import "server-only";
import { registerJob } from "./registry";
import { LATE_FEE_JOB } from "../billing/engine";
import { handleLateFee } from "../billing/latefee";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "../billing/runs";
import { EMAIL_DISPATCH_JOB, handleEmailDispatch } from "../communications/dispatch";
import { handlePublishScheduled, PUBLISH_SCHEDULED_JOB } from "../communications/scheduled";
import { DUES_REMINDERS_JOB, handleDuesReminders } from "../communications/reminders";
import { env } from "../env";
import { REPORT_EXPORT_JOB } from "../reports/exports/constants";
import { failExportOfDeadJob, handleReportExport } from "../reports/exports/job";
import { failBatchOfDeadJob, COMMIT_JOB, handleImportCommit } from "../imports/commit";
import { handleImportParse } from "../imports/parse";
import { handleImportValidate, VALIDATE_JOB } from "../imports/validate";
import { PARSE_JOB } from "../imports/upload";
import { handleEmergencyMail } from "../maintenance/emergency-job";
import { PAYMENT_EXPIRE_JOB, handleExpireOnline } from "../payments/online";

/*
 * The one place that registers the known job types. This is the only file that imports feature
 * handlers: a feature adds its type here (one line) and nothing else about the runner changes.
 */
registerJob("maintenance.emergency_mail", handleEmergencyMail);
// billing
registerJob(CYCLE_RUN_JOB, handleCycleRun, { onDead: failRunOfDeadJob });
registerJob(LATE_FEE_JOB, handleLateFee);
// payments
registerJob(PAYMENT_EXPIRE_JOB, handleExpireOnline);
// communications part 2
registerJob(EMAIL_DISPATCH_JOB, handleEmailDispatch);
registerJob(DUES_REMINDERS_JOB, handleDuesReminders, {
  daily: { hourUtc: (limits) => limits.DUES_REMINDER_HOUR_UTC ?? env().DUES_REMINDER_HOUR_UTC },
});
registerJob(PUBLISH_SCHEDULED_JOB, handlePublishScheduled);
// dashboard-and-reports
registerJob(REPORT_EXPORT_JOB, handleReportExport, { onDead: failExportOfDeadJob });
// bulk-import
registerJob(PARSE_JOB, handleImportParse, { onDead: failBatchOfDeadJob });
registerJob(VALIDATE_JOB, handleImportValidate, { onDead: failBatchOfDeadJob });
registerJob(COMMIT_JOB, handleImportCommit, { onDead: failBatchOfDeadJob });
