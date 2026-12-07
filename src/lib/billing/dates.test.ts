import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  compareDates,
  daysBetween,
  daysInMonth,
  fromEpochDays,
  parseDate,
  toEpochDays,
} from "./dates";

describe("calendar date arithmetic", () => {
  // AC4
  it("counts days from the epoch both ways, across leap years and the year boundary", () => {
    expect(toEpochDays("1970-01-01")).toBe(0);
    expect(toEpochDays("2027-01-01")).toBe(20_819);
    expect(fromEpochDays(20_819)).toBe("2027-01-01");
    for (const date of ["1999-12-31", "2000-02-29", "2024-02-29", "2027-12-31", "2100-03-01"]) {
      expect(fromEpochDays(toEpochDays(date))).toBe(date);
    }
    expect(daysBetween("2027-01-01", "2028-01-01")).toBe(365);
    expect(daysBetween("2028-01-01", "2029-01-01")).toBe(366);
    expect(daysBetween("2027-02-01", "2027-03-01")).toBe(28);
    expect(daysBetween("2028-02-01", "2028-03-01")).toBe(29);
    expect(daysBetween("2027-01-31", "2027-01-01")).toBe(-30);
  });

  // AC4
  it("adds days and months, clamping the day to a shorter month", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-11-15", 3)).toBe("2028-02-15");
    expect(addMonths("2027-01-15", -2)).toBe("2026-11-15");
  });

  it("knows the length of every month", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => daysInMonth(2027, m))).toEqual([
      31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ]);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
  });

  it("refuses what is not a date", () => {
    for (const bad of ["2027-02-29", "2027-13-01", "2027-00-10", "27-01-01", "2027-1-1", ""]) {
      expect(() => parseDate(bad)).toThrow(RangeError);
    }
  });

  it("orders ISO dates", () => {
    expect(compareDates("2027-01-01", "2027-01-02")).toBe(-1);
    expect(compareDates("2027-01-02", "2027-01-02")).toBe(0);
    expect(compareDates("2028-01-01", "2027-12-31")).toBe(1);
  });
});
