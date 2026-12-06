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
