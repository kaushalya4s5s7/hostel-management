import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Ids in the order they appear, from table rows (`| ID |`) or headings (`### ID:`). */
function ids(file: string, pattern: RegExp): string[] {
  return [...readFileSync(file, "utf8").matchAll(pattern)].map((match) => match[1] ?? "");
}

function duplicates(list: string[]): string[] {
  return list.filter((id, index) => list.indexOf(id) !== index);
}

// Retro R26: two branches each added "R16", and TD13/TD14 were reused for new debt, so a
// reference such as "see TD13" pointed at two different items.
describe("document ids are unique", () => {
  it("retro log: every R# heading is used once and they run without gaps", () => {
    const headings = ids("docs/harness/retro-log.md", /^### (R\d+):/gm);
    expect(duplicates(headings)).toEqual([]);
    const numbers = headings.map((id) => Number(id.slice(1))).sort((a, b) => a - b);
    expect(numbers).toEqual(numbers.map((_, index) => numbers[0]! + index));
  });

  it("retro log: the summary table repeats no R#", () => {
    expect(duplicates(ids("docs/harness/retro-log.md", /^\| (R\d+) \|/gm))).toEqual([]);
  });

  it("tech debt: every TD# and KD# is used once", () => {
    expect(duplicates(ids("docs/tech-debt.md", /^\| ((?:TD|KD)\d+) \|/gm))).toEqual([]);
  });
});
