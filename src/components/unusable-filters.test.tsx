import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UnusableFilters } from "./unusable-filters";

/** review-round-1 AC7: the notice names the filters and links to the unfiltered list. */
describe("UnusableFilters", () => {
  // AC7
  it("renders nothing when every filter is usable", () => {
    expect(
      renderToStaticMarkup(<UnusableFilters labels={[]} href="/o/a/expenses" linkLabel="All" />),
    ).toBe("");
  });

  // AC7
  it("names the filters in an alert and links to the list without filters", () => {
    const html = renderToStaticMarkup(
      <UnusableFilters
        labels={["Status", "Priority"]}
        href="/o/a/maintenance"
        linkLabel="Show all tickets"
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Status, Priority: not a value from the list");
    expect(html).toContain("ignores them");
    expect(html).toMatch(/<a[^>]*href="\/o\/a\/maintenance"[^>]*>Show all tickets<\/a>/);
  });

  // AC7
  it("says it for one filter", () => {
    const html = renderToStaticMarkup(
      <UnusableFilters labels={["Category"]} href="/x" linkLabel="Show all" />,
    );
    expect(html).toContain("ignores it");
  });
});
