/**
 * Effective subscription status (F17.1, F17.3): computed from the stored row and the Clock on
 * every read, so no job is needed. Pure: no I/O, no `server-only`, usable by ctx and tests.
 *
 * - `trialing`: until `trialEndsAt` (exclusive: at that instant the trial is over)
 * - `active`: until `currentPeriodEnd` (null = no end date)
 * - `grace`: `graceDays` after the trial or period ends
 * - `read_only`: after grace, or when set so by hand (`setSubscriptionStatus`)
 * - `closed`: set only by account closure (part 2)
 */
export const EFFECTIVE_STATUSES = ["trialing", "active", "grace", "read_only", "closed"] as const;
export type EffectiveStatus = (typeof EFFECTIVE_STATUSES)[number];

/** Defaults of `TRIAL_DAYS` and `GRACE_DAYS` (the env module's defaults). */
export const DEFAULT_TRIAL_DAYS = 14;
export const DEFAULT_GRACE_DAYS = 7;

export type StoredStatus = "trialing" | "active" | "read_only" | "closed";

export interface SubscriptionDates {
  status: StoredStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}

export interface StatusDetail {
  status: EffectiveStatus;
  /** When the current phase ends (trial/period end; end of grace): null if it doesn't. */
  endsAt: Date | null;
  /** When writes stop (end of grace) for a trial, active or grace subscription; else null. */
  readOnlyFrom: Date | null;
}

const DAY_MS = 86_400_000;

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function effectiveStatus(
  row: SubscriptionDates,
  now: Date,
  graceDays: number = DEFAULT_GRACE_DAYS,
): StatusDetail {
  if (row.status === "closed") return { status: "closed", endsAt: null, readOnlyFrom: null };
  if (row.status === "read_only") return { status: "read_only", endsAt: null, readOnlyFrom: null };
  const end = row.status === "trialing" ? row.trialEndsAt : row.currentPeriodEnd;
  // An active subscription without an end date never lapses; a trial without one can't exist
  // (check constraint), but fails closed if it ever did.
  if (!end) {
    return row.status === "active"
      ? { status: "active", endsAt: null, readOnlyFrom: null }
      : { status: "read_only", endsAt: null, readOnlyFrom: null };
  }
  const graceEnd = addDays(end, graceDays);
  if (now.getTime() < end.getTime()) {
    return { status: row.status, endsAt: end, readOnlyFrom: graceEnd };
  }
  if (now.getTime() < graceEnd.getTime()) {
    return { status: "grace", endsAt: graceEnd, readOnlyFrom: graceEnd };
  }
  return { status: "read_only", endsAt: null, readOnlyFrom: null };
}

/** Whole days from `now` until `until`, rounded up (a trial ending in 3 h has 1 day left). */
export function daysUntil(until: Date, now: Date): number {
  return Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY_MS));
}

/** Whether writes are refused in this status (F17.3). */
export function isReadOnlyStatus(status: EffectiveStatus): boolean {
  return status === "read_only" || status === "closed";
}
