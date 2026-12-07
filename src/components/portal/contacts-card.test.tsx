import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ContactsCard } from "./contacts-card";

// resident-portal AC16: no serious accessibility violation. A `dl` may hold only groups whose
// direct children are `dt` and `dd` (axe rules `definition-list` and `dlitem`).
describe("ContactsCard", () => {
  it("puts every dt and dd directly inside its group of the dl", () => {
    const html = renderToStaticMarkup(
      <ContactsCard
        propertyName="Demo One"
        address="1 Main Road"
        officePhone="+911234567890"
        emergencyPhone="+911234567891"
        officeEmail="office@example.com"
        officeHours="9 to 6"
      />,
    );
    const list = /<dl[^>]*>(.*)<\/dl>/s.exec(html)?.[1] ?? "";
    const groups = list.split(/(?=<div[^>]*><dt)/).filter(Boolean);
    expect(groups).toHaveLength(4);
    for (const group of groups) {
      // <div><dt>…</dt><dd>…</dd></div> and nothing else at the group's top level.
      expect(group).toMatch(/^<div[^>]*><dt[^>]*>.*<\/dt><dd>.*<\/dd><\/div>$/s);
    }
    // Nothing between the dl and its groups.
    expect(list.startsWith("<div")).toBe(true);
  });
});
