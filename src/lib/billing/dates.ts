/*
 * Calendar-date arithmetic on `YYYY-MM-DD` strings, in integers (billing, spec F7.1). A date here
 * is a day in a property's time zone, never an instant, so there is no `Date` object, no UTC
 * and no daylight saving in any of it. Days are counted from the civil calendar (proleptic
 * Gregorian) with Howard Hinnant's algorithms.
 */

export interface Civil {
  year: number;
  /** 1 to 12 */
  month: number;
  day: number;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function parseDate(date: string): Civil {
  const match = DATE.exec(date);
  if (!match) throw new RangeError(`not a date: ${date}`);
  const civil = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (
    civil.month < 1 ||
    civil.month > 12 ||
    civil.day < 1 ||
    civil.day > daysInMonth(civil.year, civil.month)
  ) {
    throw new RangeError(`not a date: ${date}`);
  }
  return civil;
}

export function formatCivil({ year, month, day }: Civil): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Days since 1970-01-01 (negative before it). */
export function toEpochDays(date: string): number {
  const { year, month, day } = parseDate(date);
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function fromEpochDays(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return formatCivil({ year, month, day });
}

export function addDays(date: string, days: number): string {
  return fromEpochDays(toEpochDays(date) + days);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return toEpochDays(to) - toEpochDays(from);
}

/** The month a date falls in, as a count of months (`year * 12 + month - 1`). */
export function monthIndex(date: string): number {
  const { year, month } = parseDate(date);
  return year * 12 + (month - 1);
}

/** The date in month `index` (see `monthIndex`) on `day`, which must exist in every month (1 to 28). */
export function dateInMonth(index: number, day: number): string {
  const year = Math.floor(index / 12);
  return formatCivil({ year, month: index - year * 12 + 1, day });
}

/** `n` months later, the day clamped to the end of a shorter month (31 Jan + 1 month = 28 Feb). */
export function addMonths(date: string, n: number): string {
  const { day } = parseDate(date);
  const index = monthIndex(date) + n;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return formatCivil({ year, month, day: Math.min(day, daysInMonth(year, month)) });
}

/** ISO dates sort as text. */
export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}
