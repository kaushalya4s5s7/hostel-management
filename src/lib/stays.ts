/** Words and formats for stays, shared by the staff pages and the resident portal. */

export const BILLING_CYCLE_LABELS = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  semester: "Per semester",
  annual: "Annual",
} as const;

export const STAY_STATUS_LABELS = {
  active: "Active",
  ended: "Ended",
  cancelled: "Cancelled",
  expired: "Expired",
} as const;

/** A calendar date (`2026-12-07`) as people read it: `7 Dec 2026`. No time zone is involved. */
export function formatDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw new RangeError("formatDay: invalid date");
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(parsed);
}
