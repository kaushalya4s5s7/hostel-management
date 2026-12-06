import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE, propertyDate } from "./dates";

describe("propertyDate", () => {
  // AC12: India is UTC+05:30, so the date changes at 18:30 UTC.
  it.each([
    ["2026-03-31T18:29:59Z", "2026-03-31"],
    ["2026-03-31T18:30:00Z", "2026-04-01"],
    ["2026-12-31T18:29:59.999Z", "2026-12-31"],
    ["2026-12-31T18:30:00Z", "2027-01-01"],
    ["2028-02-28T18:30:00Z", "2028-02-29"],
  ])("%s is %s in Asia/Kolkata", (instant, expected) => {
    expect(propertyDate(new Date(instant))).toBe(expected);
  });

  // AC12
  it("defaults to Asia/Kolkata", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Asia/Kolkata");
  });

  // AC12: a property in another zone gets its own calendar date.
  it("uses the given time zone", () => {
    expect(propertyDate(new Date("2026-03-31T18:30:00Z"), "UTC")).toBe("2026-03-31");
    expect(propertyDate(new Date("2026-03-31T23:30:00Z"), "Asia/Dubai")).toBe("2026-04-01");
  });

  // AC12
  it("rejects an unknown time zone and an invalid date", () => {
    expect(() => propertyDate(new Date(), "Mars/Olympus")).toThrow(RangeError);
    expect(() => propertyDate(new Date("nope"))).toThrow(RangeError);
  });
});
