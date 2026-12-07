/** Properties default to India's zone (PRD: India-first); each property may set its own. */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/**
 * The calendar date (`YYYY-MM-DD`) of an instant in a property's time zone. Billing periods,
 * due dates and stay dates are calendar dates there, never UTC dates (ADR-018).
 */
export function propertyDate(instant: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError("propertyDate: invalid date");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * An instant as people read it, with the zone named so nobody mistakes it for their own clock:
 * `7 Dec 2026, 3:04:05 pm IST` (audit entries, AC14). Defaults to India's zone.
 */
export function formatInstant(instant: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError("formatInstant: invalid date");
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    timeZoneName: "short",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const time = `${part("hour")}:${part("minute")}:${part("second")}`;
  return `${part("day")} ${part("month")} ${part("year")}, ${time} ${part("dayPeriod").toLowerCase()} ${part("timeZoneName")}`;
}

// billing
/**
 * The instant a calendar date begins in a time zone: `2027-02-07` in `Asia/Kolkata` is
 * `2027-02-06T18:30:00Z`. Used to time a late fee at the start of its day in the property's zone
 * (billing); zones with a daylight saving shift on that day resolve to the first instant of it.
 */
export function startOfDay(date: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError("startOfDay: invalid date");
  const offsetAt = (instant: Date): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute"),
      part("second"),
    );
    return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
  };
  const midnightUtc = new Date(`${date}T00:00:00Z`);
  // Zone time = UTC + offset, so the instant is midnight minus the offset; the offset at that
  // instant can differ from the one at midnight UTC across a shift, hence the second pass.
  let instant = new Date(midnightUtc.getTime() - offsetAt(midnightUtc));
  instant = new Date(midnightUtc.getTime() - offsetAt(instant));
  return instant;
}
