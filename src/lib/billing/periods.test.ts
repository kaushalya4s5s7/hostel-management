import { describe, expect, it } from "vitest";
import {
  isBillingDay,
  nextBillingDay,
  periodContaining,
  splitByPeriods,
  targetFor,
} from "./periods";

const rules = (
  cycle: "monthly" | "quarterly" | "semester" | "annual",
  billingDay = 1,
  cycleStartMonth = 1,
) => ({
  cycle,
  billingDay,
  cycleStartMonth,
});

describe("periodContaining (AC4)", () => {
  // AC4
  it("monthly periods run from the billing day to the same day of the next month", () => {
    expect(periodContaining("2027-01-15", rules("monthly"))).toEqual({
      start: "2027-01-01",
      end: "2027-02-01",
    });
    expect(periodContaining("2027-01-01", rules("monthly"))).toEqual({
      start: "2027-01-01",
      end: "2027-02-01",
    });
    expect(periodContaining("2027-01-31", rules("monthly"))).toEqual({
      start: "2027-01-01",
      end: "2027-02-01",
    });
    // Billing day 28: 27 Jan belongs to the period that began on 28 Dec, across the year boundary.
    expect(periodContaining("2027-01-27", rules("monthly", 28))).toEqual({
      start: "2026-12-28",
      end: "2027-01-28",
    });
    expect(periodContaining("2027-01-28", rules("monthly", 28))).toEqual({
      start: "2027-01-28",
      end: "2027-02-28",
    });
    expect(periodContaining("2027-02-28", rules("monthly", 28))).toEqual({
      start: "2027-02-28",
      end: "2027-03-28",
    });
  });

  // AC4
  it("handles February in leap and non-leap years", () => {
    expect(periodContaining("2027-02-15", rules("monthly"))).toEqual({
      start: "2027-02-01",
      end: "2027-03-01",
    });
    expect(periodContaining("2028-02-29", rules("monthly"))).toEqual({
      start: "2028-02-01",
      end: "2028-03-01",
    });
    expect(periodContaining("2028-02-27", rules("monthly", 28))).toEqual({
      start: "2028-01-28",
      end: "2028-02-28",
    });
    expect(periodContaining("2028-02-28", rules("monthly", 28))).toEqual({
      start: "2028-02-28",
      end: "2028-03-28",
    });
  });

  // AC4
  it("quarters, semesters and the year count from January by default", () => {
    expect(periodContaining("2027-02-10", rules("quarterly"))).toEqual({
      start: "2027-01-01",
      end: "2027-04-01",
    });
    expect(periodContaining("2027-04-01", rules("quarterly"))).toEqual({
      start: "2027-04-01",
      end: "2027-07-01",
    });
    expect(periodContaining("2027-12-31", rules("quarterly"))).toEqual({
      start: "2027-10-01",
      end: "2028-01-01",
    });
    expect(periodContaining("2027-06-30", rules("semester"))).toEqual({
      start: "2027-01-01",
      end: "2027-07-01",
    });
    expect(periodContaining("2027-07-01", rules("semester"))).toEqual({
      start: "2027-07-01",
      end: "2028-01-01",
    });
    expect(periodContaining("2027-11-05", rules("annual"))).toEqual({
      start: "2027-01-01",
      end: "2028-01-01",
    });
  });

  // AC4
  it("counts from the cycle start month: July gives Jul–Dec and Jan–Jun, and a year from July", () => {
    expect(periodContaining("2027-03-01", rules("semester", 1, 7))).toEqual({
      start: "2027-01-01",
      end: "2027-07-01",
    });
    expect(periodContaining("2027-08-15", rules("semester", 1, 7))).toEqual({
      start: "2027-07-01",
      end: "2028-01-01",
    });
    expect(periodContaining("2027-03-01", rules("annual", 1, 7))).toEqual({
      start: "2026-07-01",
      end: "2027-07-01",
    });
    expect(periodContaining("2027-07-01", rules("annual", 1, 7))).toEqual({
      start: "2027-07-01",
      end: "2028-07-01",
    });
    // Quarters from August: Aug/Nov/Feb/May.
    expect(periodContaining("2027-01-20", rules("quarterly", 1, 8))).toEqual({
      start: "2026-11-01",
      end: "2027-02-01",
    });
    expect(periodContaining("2027-02-01", rules("quarterly", 1, 8))).toEqual({
      start: "2027-02-01",
      end: "2027-05-01",
    });
  });

  // AC4
  it("longer periods start on the billing day: 27 Jan with billing day 28 is still in the previous quarter", () => {
    expect(periodContaining("2027-01-27", rules("quarterly", 28))).toEqual({
      start: "2026-10-28",
      end: "2027-01-28",
    });
    expect(periodContaining("2027-01-28", rules("quarterly", 28))).toEqual({
      start: "2027-01-28",
      end: "2027-04-28",
    });
    expect(periodContaining("2027-01-28", rules("annual", 28, 7))).toEqual({
      start: "2026-07-28",
      end: "2027-07-28",
    });
  });

  // AC4
  it("every date lies in exactly the period it is given, for every cycle, billing day and start month", () => {
    for (const cycle of ["monthly", "quarterly", "semester", "annual"] as const) {
      for (const billingDay of [1, 15, 28]) {
        for (const cycleStartMonth of [1, 4, 7, 12]) {
          let previousEnd: string | null = null;
          for (let day = 0; day < 800; day += 7) {
            const date = new Date(Date.UTC(2026, 11, 1 + day)).toISOString().slice(0, 10);
            const period = periodContaining(date, rules(cycle, billingDay, cycleStartMonth));
            expect(period.start <= date && date < period.end).toBe(true);
            expect(isBillingDay(period.start, billingDay)).toBe(true);
            expect(isBillingDay(period.end, billingDay)).toBe(true);
            // Periods tile the calendar: the next one starts where this one ends.
            expect(
              periodContaining(period.end, rules(cycle, billingDay, cycleStartMonth)).start,
            ).toBe(period.end);
            if (previousEnd !== null) expect(period.end >= previousEnd).toBe(true);
            previousEnd = period.end;
          }
        }
      }
    }
  });
});

describe("splitByPeriods and the run target (AC4)", () => {
  // AC4
  it("splits a range at the stay's period boundaries and marks full periods", () => {
    expect(splitByPeriods("2027-01-12", "2027-03-01", rules("monthly"))).toEqual([
      {
        period: { start: "2027-01-01", end: "2027-02-01" },
        from: "2027-01-12",
        to: "2027-02-01",
        full: false,
      },
      {
        period: { start: "2027-02-01", end: "2027-03-01" },
        from: "2027-02-01",
        to: "2027-03-01",
        full: true,
      },
    ]);
    expect(splitByPeriods("2027-02-10", "2027-04-01", rules("quarterly"))).toEqual([
      {
        period: { start: "2027-01-01", end: "2027-04-01" },
        from: "2027-02-10",
        to: "2027-04-01",
        full: false,
      },
    ]);
    expect(splitByPeriods("2027-01-01", "2027-01-01", rules("monthly"))).toEqual([]);
  });

  // AC4
  it("targets the end of the stay's period containing the run's period start, or the stay's end if earlier", () => {
    expect(targetFor("2027-01-01", null, rules("monthly"))).toBe("2027-02-01");
    expect(targetFor("2027-03-01", null, rules("quarterly"))).toBe("2027-04-01");
    expect(targetFor("2027-02-01", null, rules("semester"))).toBe("2027-07-01");
    expect(targetFor("2027-01-01", "2027-01-16", rules("monthly"))).toBe("2027-01-16");
    expect(targetFor("2027-01-01", "2027-03-05", rules("monthly"))).toBe("2027-02-01");
  });

  it("finds billing days and the next one on the monthly grid", () => {
    expect(isBillingDay("2027-01-28", 28)).toBe(true);
    expect(isBillingDay("2027-01-27", 28)).toBe(false);
    expect(nextBillingDay("2027-01-10", 1)).toBe("2027-02-01");
    expect(nextBillingDay("2027-01-01", 1)).toBe("2027-02-01");
    expect(nextBillingDay("2027-01-27", 28)).toBe("2027-01-28");
    expect(nextBillingDay("2027-01-28", 28)).toBe("2027-02-28");
  });
});
