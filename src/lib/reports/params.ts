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
