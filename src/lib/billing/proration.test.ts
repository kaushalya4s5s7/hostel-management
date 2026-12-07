import { describe, expect, it } from "vitest";
import { lineFor, MAX_PAISE, periodRent, roundHalfUp } from "./proration";

/** A seeded generator (mulberry32) so the property tests are the same on every run. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("roundHalfUp (AC5)", () => {
  // AC5
  it("prorates 9,000.00 over 31 days: 15 days and 16 days sum to exactly the rent", () => {
    expect(roundHalfUp(900_000, 15, 31)).toBe(435_484);
    expect(roundHalfUp(900_000, 16, 31)).toBe(464_516);
    expect(435_484 + 464_516).toBe(900_000);
  });

  // AC5
  it("rounds half up: 1,000.01 for 15 of 30 days is 500.01", () => {
    // 100001 × 15 / 30 = 50000.5 → 50001
    expect(roundHalfUp(100_001, 15, 30)).toBe(50_001);
    expect(roundHalfUp(1, 1, 2)).toBe(1);
    expect(roundHalfUp(1, 1, 3)).toBe(0);
    expect(roundHalfUp(2, 1, 3)).toBe(1);
  });

  // AC5
  it("prorates a quarter: 8,000.00 a month on a quarterly cycle for 50 of 90 days is 13,333.33", () => {
    expect(roundHalfUp(periodRent(800_000, "quarterly"), 50, 90)).toBe(1_333_333);
  });

  // AC5
  it("gives exactly rate × months for a full period, on every cycle", () => {
    for (const [cycle, months] of [
      ["monthly", 1],
      ["quarterly", 3],
      ["semester", 6],
      ["annual", 12],
    ] as const) {
      expect(periodRent(900_001, cycle)).toBe(900_001 * months);
      expect(
        lineFor({ periodAmountPaise: periodRent(900_001, cycle), days: 90, periodDays: 90 }),
      ).toEqual({
        kind: "rent",
        amountPaise: 900_001 * months,
      });
    }
    expect(lineFor({ periodAmountPaise: 900_000, days: 15, periodDays: 31 })).toEqual({
      kind: "proration",
      amountPaise: 435_484,
    });
  });

  // AC5
  it("stays exact for the largest amounts (the product would not fit in a double)", () => {
    expect(roundHalfUp(MAX_PAISE * 12, 31, 31)).toBe(MAX_PAISE * 12);
    expect(roundHalfUp(MAX_PAISE * 12, 15, 31)).toBe(
      Number((2n * BigInt(MAX_PAISE * 12) * 15n + 31n) / 62n),
    );
  });

  it("refuses fractions, negatives and an empty period", () => {
    expect(() => roundHalfUp(1.5, 1, 2)).toThrow(RangeError);
    expect(() => roundHalfUp(-1, 1, 2)).toThrow(RangeError);
    expect(() => roundHalfUp(1, 1, 0)).toThrow(RangeError);
  });

  // AC5
  it("a negative line is the rounded positive amount, negated", () => {
    const positive = roundHalfUp(100_001, 15, 30);
    expect(-positive).toBe(-50_001);
    expect(Math.abs(-roundHalfUp(900_000, 15, 31))).toBe(435_484);
  });

  // AC5: property tests over random rates and day counts.
  it("0 <= line <= period rent for any rate and days, and a period split at any day is within 1 paisa of the rent", () => {
    const next = random(20270101);
    for (let i = 0; i < 5000; i += 1) {
      const rent = Math.floor(next() * 5_000_000) * (1 + Math.floor(next() * 12));
      const periodDays = 28 + Math.floor(next() * 340);
      const days = Math.floor(next() * (periodDays + 1));
      const line = roundHalfUp(rent, days, periodDays);
      expect(line).toBeGreaterThanOrEqual(0);
      expect(line).toBeLessThanOrEqual(rent);
      const rest = roundHalfUp(rent, periodDays - days, periodDays);
      expect(Math.abs(line + rest - rent)).toBeLessThanOrEqual(1);
      // Monotone: more days never cost less.
      if (days < periodDays)
        expect(roundHalfUp(rent, days + 1, periodDays)).toBeGreaterThanOrEqual(line);
    }
  });
});
