import "server-only";

/** What pages and actions may use from the platform console (ARCHITECTURE.md). */
export {
  purgeOrganisation,
  purgeOrganisationSchema,
  PURGE_BATCH,
  type PurgeDeps,
  type PurgeResult,
} from "./purge";
export {
  changePlan,
  changePlanSchema,
  consoleQuerySchema,
  extendTrial,
  extendTrialSchema,
  listOrganisations,
  recordRenewal,
  recordRenewalSchema,
  setSubscriptionStatus,
  setSubscriptionStatusSchema,
  SETTABLE_STATUSES,
  type ConsolePage,
  type ConsoleRow,
} from "./console";
