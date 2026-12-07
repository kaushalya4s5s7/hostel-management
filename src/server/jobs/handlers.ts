import "server-only";
import { registerJob } from "./registry";
import { LATE_FEE_JOB } from "../billing/engine";
import { handleLateFee } from "../billing/latefee";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "../billing/runs";
import { failBatchOfDeadJob, COMMIT_JOB, handleImportCommit } from "../imports/commit";
import { handleImportParse } from "../imports/parse";
import { handleImportValidate, VALIDATE_JOB } from "../imports/validate";
import { PARSE_JOB } from "../imports/upload";
import { handleEmergencyMail } from "../maintenance/emergency-job";

/*
 * The one place that registers the known job types. This is the only file that imports feature
 * handlers: a feature adds its type here (one line) and nothing else about the runner changes.
 */
registerJob("maintenance.emergency_mail", handleEmergencyMail);
// billing
registerJob(CYCLE_RUN_JOB, handleCycleRun, { onDead: failRunOfDeadJob });
registerJob(LATE_FEE_JOB, handleLateFee);
// bulk-import
registerJob(PARSE_JOB, handleImportParse, { onDead: failBatchOfDeadJob });
registerJob(VALIDATE_JOB, handleImportValidate, { onDead: failBatchOfDeadJob });
registerJob(COMMIT_JOB, handleImportCommit, { onDead: failBatchOfDeadJob });
