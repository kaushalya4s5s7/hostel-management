export const INVOICE_KIND_FILTERS = [
  "cycle",
  "adhoc",
  "deposit",
  "adjustment",
  "opening_balance",
] as const;
export const INVOICE_STATUS_FILTERS = ["issued", "partially_paid", "paid", "void"] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The invoice list's URL filters that were given but can't be used (billing AC22), by their
 * form label and in form order. The page shows them instead of silently listing everything.
 * An empty value is "not given": the filter form submits its empty selects.
 */
export function invalidInvoiceFilters(
  query: Partial<Record<"property" | "period" | "kind" | "status" | "page", string>>,
  propertyIds: readonly string[],
): string[] {
  const invalid: string[] = [];
  if (query.property && !propertyIds.includes(query.property)) invalid.push("Property");
  if (query.period && !DAY.test(query.period)) invalid.push("Period");
  if (query.kind && !(INVOICE_KIND_FILTERS as readonly string[]).includes(query.kind)) {
    invalid.push("Kind");
  }
  if (query.status && !(INVOICE_STATUS_FILTERS as readonly string[]).includes(query.status)) {
    invalid.push("Status");
  }
  if (query.page) {
    const page = Number(query.page);
    if (!Number.isInteger(page) || page < 1) invalid.push("Page");
  }
  return invalid;
}
