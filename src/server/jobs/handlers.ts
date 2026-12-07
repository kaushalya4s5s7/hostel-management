import "server-only";
import { registerJob } from "./registry";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "../billing/runs";
import { handleEmergencyMail } from "../maintenance/emergency-job";

/*
 * The one place that registers the known job types. This is the only file that imports feature
 * handlers: a feature adds its type here (one line) and nothing else about the runner changes.
 */
registerJob("maintenance.emergency_mail", handleEmergencyMail);
// billing
registerJob(CYCLE_RUN_JOB, handleCycleRun, { onDead: failRunOfDeadJob });
