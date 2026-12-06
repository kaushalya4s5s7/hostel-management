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
