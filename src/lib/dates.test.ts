import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE, formatInstant, propertyDate } from "./dates";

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

describe("formatInstant", () => {
  // AC14: the activity page shows times in Asia/Kolkata with the zone named.
  it.each([
    ["2026-12-07T09:34:05Z", "7 Dec 2026, 3:04:05 pm IST"],
    ["2026-03-31T18:30:00Z", "1 Apr 2026, 12:00:00 am IST"],
    ["2026-01-01T06:30:09Z", "1 Jan 2026, 12:00:09 pm IST"],
  ])("%s is %s", (instant, expected) => {
    expect(formatInstant(new Date(instant))).toBe(expected);
  });

  // AC14
  it("names another zone when given one, and rejects an invalid date", () => {
    expect(formatInstant(new Date("2026-12-07T09:34:05Z"), "UTC")).toBe(
      "7 Dec 2026, 9:34:05 am UTC",
    );
    expect(() => formatInstant(new Date("nope"))).toThrow(RangeError);
  });
});
