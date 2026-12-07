import { describe, expect, it } from "vitest";
import { formatDay } from "./stays";

describe("formatDay", () => {
  // AC14: dates in the history read as people write them, with no zone shift
  it("formats a calendar date without a time zone shift", () => {
    expect(formatDay("2026-12-07")).toBe("7 Dec 2026");
    expect(formatDay("2027-01-01")).toBe("1 Jan 2027");
  });

  it("refuses a date that isn't one", () => {
    expect(() => formatDay("soon")).toThrow(RangeError);
  });
});
