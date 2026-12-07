import { propertyDate } from "./dates";

/**
 * The resident's portal access phase (F15.2, ADR-029): `current` while they live or are about to
 * live in the hostel, `former` for the property's retention window after they left, `ended` after
 * it. Computed for every portal request from the resident's record; nothing is stored, so a
 * changed `checkout_retention_days` applies at once.
 */
export type PortalAccess = "current" | "former" | "ended";

export interface PortalAccessInput {
  /** The resident's status; null when the membership has no resident record linked yet. */
  status: "prospect" | "active" | "notice" | "checked_out" | null;
  /** The end (`upper(period)`, `YYYY-MM-DD`) of the resident's last ended stay, if any. */
  lastExitDate: string | null;
  /** `checkout_retention_days` of that stay's property. */
  retentionDays: number | null;
  /** That property's time zone. */
  timezone: string | null;
  now: Date;
}

export interface PortalAccessResult {
  access: PortalAccess;
  /** For `former` and `ended`: the exit date. */
  exitDate?: string;
  /** For `former` and `ended`: the first day without access (exit date + retention). */
  accessUntil?: string;
}

/** A calendar date plus whole days (`2027-01-31` + 90 = `2027-05-01`); no time zone involved. */
export function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw new RangeError("addDays: invalid date");
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * `current` for prospects, active and on-notice residents and for a membership without a record;
 * for a checked-out resident `former` while today (in the property's time zone) is before the
 * exit date plus the retention days, `ended` from that day on, and `ended` without an ended stay.
 */
export function portalAccessOf(input: PortalAccessInput): PortalAccessResult {
  if (input.status !== "checked_out") return { access: "current" };
  if (!input.lastExitDate || input.retentionDays === null) return { access: "ended" };
  const accessUntil = addDays(input.lastExitDate, input.retentionDays);
  const today = propertyDate(input.now, input.timezone ?? undefined);
  return {
    access: today < accessUntil ? "former" : "ended",
    exitDate: input.lastExitDate,
    accessUntil,
  };
}
