import { describe, expect, it } from "vitest";

import { invalidInvoiceFilters } from "./invoice-filters";

const PROPERTY = "0b0f6c0e-6f0a-4c38-9d1e-3a2f7f0f7a11";

// billing AC22: a bad filter is reported to the user, not silently dropped.
describe("invalidInvoiceFilters", () => {
  it("accepts no filters and every valid filter", () => {
    expect(invalidInvoiceFilters({}, [PROPERTY])).toEqual([]);
    expect(
      invalidInvoiceFilters(
        {
          property: PROPERTY,
          period: "2026-12-01",
          kind: "cycle",
          status: "partially_paid",
          page: "2",
        },
        [PROPERTY],
      ),
    ).toEqual([]);
  });

  it("names each filter whose value can't be used", () => {
    expect(
      invalidInvoiceFilters(
        { property: "nope", period: "December", kind: "nope", status: "bogus", page: "0" },
        [PROPERTY],
      ),
    ).toEqual(["Property", "Period", "Kind", "Status", "Page"]);
    expect(invalidInvoiceFilters({ page: "abc" }, [])).toEqual(["Page"]);
    expect(invalidInvoiceFilters({ page: "1.5" }, [])).toEqual(["Page"]);
  });

  it("treats an empty value as not given (the form submits empty selects)", () => {
    expect(invalidInvoiceFilters({ property: "", kind: "", status: "", page: "" }, [])).toEqual([]);
  });

  it("a property outside the caller's list is not usable", () => {
    expect(invalidInvoiceFilters({ property: PROPERTY }, [])).toEqual(["Property"]);
  });
});
