/** One URL filter of a list page: its form label, the value given and the values it accepts. */
export interface FilterCheck {
  label: string;
  value: string | undefined;
  allowed: readonly string[];
}

/**
 * The filters that were given but can't be used (review-round-1 AC7; maintenance AC3, dashboard
 * AC7), by their form label and in the order given. A list page shows them instead of silently
 * listing everything. An empty value is "not given": a filter form submits its empty selects.
 */
export function unusableFilters(checks: readonly FilterCheck[]): string[] {
  return checks
    .filter((check) => check.value !== undefined && check.value !== "")
    .filter((check) => !check.allowed.includes(check.value!))
    .map((check) => check.label);
}

/** A page number given in the URL that is not a whole number from 1. */
export function unusablePage(value: string | undefined): boolean {
  if (value === undefined || value === "") return false;
  return !/^[1-9][0-9]{0,8}$/.test(value);
}
