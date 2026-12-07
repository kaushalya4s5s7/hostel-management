import "server-only";
import { registerJob } from "./registry";
import { LATE_FEE_JOB } from "../billing/engine";
import { handleLateFee } from "../billing/latefee";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "../billing/runs";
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
