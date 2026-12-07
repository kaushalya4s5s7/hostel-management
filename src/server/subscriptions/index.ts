import "server-only";
import { env } from "../env";

/** What pages, actions and other modules may use from subscriptions (ARCHITECTURE.md). */
export {
  createTrialSubscription,
  listPlans,
  planOverview,
  subscriptionFor,
  usage,
  type PlanOverview,
  type PlanView,
  type SubscriptionView,
  type Usage,
} from "./service";
export {
  reopenOrganisation,
  requestClosure,
  requestClosureSchema,
  type ClosureCtx,
} from "./closure";
export {
  addDays,
  daysUntil,
  DEFAULT_GRACE_DAYS,
  DEFAULT_TRIAL_DAYS,
  effectiveStatus,
  EFFECTIVE_STATUSES,
  isReadOnlyStatus,
  type EffectiveStatus,
  type StatusDetail,
} from "./status";

/** `TRIAL_DAYS`, for the sign-up action. */
export function trialDaysSetting(): number {
  return env().TRIAL_DAYS;
}

/** `GRACE_DAYS`, for getCtx. */
export function graceDaysSetting(): number {
  return env().GRACE_DAYS;
}

/** `SUPPORT_ACCESS_MAX_HOURS`, for the grant form. */
export function supportAccessMaxHoursSetting(): number {
  return env().SUPPORT_ACCESS_MAX_HOURS;
}

/** `CLOSURE_RETENTION_DAYS`, for the closure panel's text. */
export function closureRetentionDaysSetting(): number {
  return env().CLOSURE_RETENTION_DAYS;
}
