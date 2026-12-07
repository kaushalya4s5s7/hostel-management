/** Reading the URL of a Reports page: plain strings in, checked values out. */
export type SearchParams = Record<string, string | string[] | undefined>;

export const text = (value: string | string[] | undefined): string =>
  typeof value === "string" ? value : "";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `?property=` filter when it looks like an id (anything else is ignored), else undefined. */
export function propertyParam(params: SearchParams): string | undefined {
  const value = text(params.property);
  return UUID.test(value) ? value : undefined;
}

/** The `?page=` number, 1 when missing or not a positive whole number. */
export function pageParam(params: SearchParams): number {
  const value = Number(text(params.page));
  return Number.isInteger(value) && value >= 1 && value <= 100_000 ? value : 1;
}

/** `base` with the given query values (empty ones left out). */
export function hrefWith(
  base: string,
  values: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "" && !(key === "page" && value === 1)) {
      query.set(key, String(value));
    }
  }
  const qs = query.toString();
  return qs ? `${base}?${qs}` : base;
}

/** A filter value read from the URL: the value to use, and a message when the URL's was refused. */
export interface Checked<T> {
  value: T | undefined;
  notice: string | null;
}

/** A whole number within `[min, max]`; anything else falls back to the default, with a message. */
export function intParam(raw: string, min: number, max: number, message: string): Checked<number> {
  if (raw === "") return { value: undefined, notice: null };
  const value = Number(raw);
  if (Number.isInteger(value) && value >= min && value <= max) return { value, notice: null };
  return { value: undefined, notice: message };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * A `from`/`to` pair of dates: a malformed date is ignored; a range that ends before it starts is
 * dropped whole. Either way the notice says what was not applied.
 */
export function dateRangeParam(
  rawFrom: string,
  rawTo: string,
): { from: string | undefined; to: string | undefined; notice: string | null } {
  const from = validDate(rawFrom) ? rawFrom : undefined;
  const to = validDate(rawTo) ? rawTo : undefined;
  const malformed = (rawFrom !== "" && !from) || (rawTo !== "" && !to);
  if (from && to && from > to) {
    return {
      from: undefined,
      to: undefined,
      notice: "The last date is before the first, so the dates were not applied.",
    };
  }
  return {
    from,
    to,
    notice: malformed ? "A date was not valid and was not applied." : null,
  };
}
