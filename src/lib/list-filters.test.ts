import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unusableFilters, unusablePage } from "./list-filters";

const STATUS = ["open", "done"] as const;
const PRIORITY = ["low", "high"] as const;

/** review-round-1 AC7 (TD177): a list page names the filters it could not use. */
describe("unusableFilters", () => {
  // AC7
  it("names the filters given with a value outside their list, in order", () => {
    expect(
      unusableFilters([
        { label: "Status", value: "nonsense", allowed: STATUS },
        { label: "Priority", value: "high", allowed: PRIORITY },
        { label: "Property", value: "not-an-id", allowed: ["p1"] },
      ]),
    ).toEqual(["Status", "Property"]);
  });

  // AC7
  it("treats an empty or missing value as not given", () => {
    expect(
      unusableFilters([
        { label: "Status", value: "", allowed: STATUS },
        { label: "Priority", value: undefined, allowed: PRIORITY },
      ]),
    ).toEqual([]);
  });

  // AC7
  it("is case sensitive, like the services", () => {
    expect(unusableFilters([{ label: "Status", value: "OPEN", allowed: STATUS }])).toEqual([
      "Status",
    ]);
  });

  // AC7
  it("refuses a page that is not a whole number from 1", () => {
    expect(["0", "-1", "1.5", "abc", "1e3"].map(unusablePage)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect([undefined, "", "1", "27"].map(unusablePage)).toEqual([false, false, false, false]);
  });

  // AC7: each page that takes filters from its address renders the notice.
  it("is rendered by every list page of the criterion", () => {
    const pages = [
      "src/app/o/[orgSlug]/billing/page.tsx",
      "src/app/o/[orgSlug]/maintenance/page.tsx",
      "src/app/o/[orgSlug]/maintenance/tasks/page.tsx",
      "src/app/o/[orgSlug]/expenses/page.tsx",
      "src/app/o/[orgSlug]/reports/tickets/page.tsx",
    ];
    for (const page of pages) {
      expect(readFileSync(page, "utf8"), page).toContain("<UnusableFilters");
    }
  });
});
