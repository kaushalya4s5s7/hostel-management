import "server-only";
import { registerJob } from "./registry";
import { LATE_FEE_JOB } from "../billing/engine";
import { handleLateFee } from "../billing/latefee";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "../billing/runs";
import { REPORT_EXPORT_JOB } from "../reports/exports/constants";
import { failExportOfDeadJob, handleReportExport } from "../reports/exports/job";
import { handleEmergencyMail } from "../maintenance/emergency-job";

/*
 * The one place that registers the known job types. This is the only file that imports feature
 * handlers: a feature adds its type here (one line) and nothing else about the runner changes.
 */
registerJob("maintenance.emergency_mail", handleEmergencyMail);
// billing
registerJob(CYCLE_RUN_JOB, handleCycleRun, { onDead: failRunOfDeadJob });
registerJob(LATE_FEE_JOB, handleLateFee);
// dashboard-and-reports
registerJob(REPORT_EXPORT_JOB, handleReportExport, { onDead: failExportOfDeadJob });
