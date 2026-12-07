import { CYCLE_MONTHS, type Cycle } from "./periods";

/** Most paise one amount may hold (10^12 = ₹10,000 crore): far below 2^53, so numbers stay exact. */
export const MAX_PAISE = 1_000_000_000_000;

/**
 * `round_half_up(a × d / D)` computed exactly in integers as `floor((2·a·d + D) / (2·D))`
 * (ADR-006, F7.4). BigInt keeps the product exact whatever the amounts.
 */
export function roundHalfUp(amountPaise: number, days: number, periodDays: number): number {
  for (const value of [amountPaise, days, periodDays]) {
    if (!Number.isInteger(value) || value < 0)
      throw new RangeError("roundHalfUp: whole numbers only");
  }
  if (periodDays === 0) throw new RangeError("roundHalfUp: a period has days");
  const a = BigInt(amountPaise);
  const d = BigInt(days);
  const D = BigInt(periodDays);
  return Number((2n * a * d + D) / (2n * D));
}

/** Rent for a whole period: the monthly rate × 1, 3, 6 or 12. */
export function periodRent(monthlyRatePaise: number, cycle: Cycle): number {
  return monthlyRatePaise * CYCLE_MONTHS[cycle];
}

export interface AmountPiece {
  /** The whole period's amount. */
  periodAmountPaise: number;
  /** Days billed and days in the period. */
  days: number;
  periodDays: number;
}

/**
 * One line's amount: the whole period's amount for a full period, else a proration. Each line
 * rounds once; a negative line is the rounded positive amount, negated (apply the sign after).
 */
export function lineFor({ periodAmountPaise, days, periodDays }: AmountPiece): {
  kind: "rent" | "proration";
  amountPaise: number;
} {
  if (days === periodDays) return { kind: "rent", amountPaise: periodAmountPaise };
  return { kind: "proration", amountPaise: roundHalfUp(periodAmountPaise, days, periodDays) };
}
