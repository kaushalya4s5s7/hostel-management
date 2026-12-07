import { addDays, daysBetween, maxDate, minDate } from "./dates";
import { CYCLE_MONTHS, splitByPeriods, targetFor, type Cycle, type PeriodRules } from "./periods";
import { formatDay } from "../stays";
import { lineFor, periodRent } from "./proration";

/*
 * The pure part of billing a stay (spec F7.1, F7.2, F7.4): from a stay, its coverage and its
 * charges to the lines of the next invoice. The cycle run and the preview both call it, so what
 * the operator confirms is what the run issues.
 */

export type LineKind =
  | "rent"
  | "proration"
  | "deposit"
  | "fee"
  | "extra"
  | "discount"
  | "concession"
  | "late_fee"
  | "adjustment"
  | "opening_balance";
export type ChargeKind = "fee" | "extra" | "discount" | "concession";

export interface PlannedLine {
  kind: LineKind;
  description: string;
  /** Signed paise: discounts and concessions are negative. */
  amountPaise: number;
  stayId: string | null;
  stayChargeId: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  capped: boolean;
}

export interface StayInput {
  id: string;
  cycle: Cycle;
  monthlyRatePaise: number;
  /** The arrival date: billing starts here. */
  billingStart: string;
  /** The first day after the stay (an ended stay), or null while it is open-ended. */
  end: string | null;
  /** The end of the days already billed (see `coverage` in the spec), or null when none. */
  coverage: string | null;
}

export interface ChargeInput {
  id: string;
  kind: ChargeKind;
  description: string;
  monthlyPaise: number;
  effectiveFrom: string;
  /** Exclusive; null while it runs on. */
  effectiveTo: string | null;
}

export interface StayPlan {
  /** The days this plan bills, `[from, to)`; null when nothing is left to bill. */
  range: { from: string; to: string } | null;
  lines: PlannedLine[];
}

/** `1 Jan 2027 – 31 Jan 2027` for the half-open range `[from, to)`: the last day is shown. */
function span(from: string, to: string): string {
  return `${formatDay(from)} – ${formatDay(addDays(to, -1))}`;
}

export const NEGATIVE_KINDS: readonly LineKind[] = ["discount", "concession"];

/**
 * What one stay owes for a run. It is billed from its coverage (or its arrival when nothing is
 * billed yet) up to the target (the end of its own period that contains `periodStart`, or its end
 * when earlier). The range is split at the stay's period boundaries: a full period is a `rent`
 * line, a part of one a `proration`. Each charge of the stay's chain that overlaps a piece is
 * billed over that piece clipped to its effective dates, with the same rounding. Lines of amount
 * 0 are left out.
 */
export function planStay(
  stay: StayInput,
  charges: readonly ChargeInput[],
  periodStart: string,
  rules: Omit<PeriodRules, "cycle">,
): StayPlan {
  const periodRules: PeriodRules = { ...rules, cycle: stay.cycle };
  const from =
    stay.coverage === null ? stay.billingStart : maxDate(stay.coverage, stay.billingStart);
  const to = targetFor(periodStart, stay.end, periodRules);
  if (from >= to) return { range: null, lines: [] };

  const lines: PlannedLine[] = [];
  for (const piece of splitByPeriods(from, to, periodRules)) {
    const periodDays = daysBetween(piece.period.start, piece.period.end);
    const days = daysBetween(piece.from, piece.to);
    const rent = lineFor({
      periodAmountPaise: periodRent(stay.monthlyRatePaise, stay.cycle),
      days,
      periodDays,
    });
    if (rent.amountPaise !== 0) {
      lines.push({
        kind: rent.kind,
        description:
          rent.kind === "rent"
            ? `Rent, ${span(piece.from, piece.to)}`
            : `Rent, ${span(piece.from, piece.to)} (${days} of ${periodDays} days)`,
        amountPaise: rent.amountPaise,
        stayId: stay.id,
        stayChargeId: null,
        periodFrom: piece.from,
        periodTo: piece.to,
        capped: false,
      });
    }
    for (const charge of charges) {
      const cf = maxDate(piece.from, charge.effectiveFrom);
      const ct = charge.effectiveTo === null ? piece.to : minDate(piece.to, charge.effectiveTo);
      if (cf >= ct) continue;
      const clipped = lineFor({
        periodAmountPaise: charge.monthlyPaise * CYCLE_MONTHS[stay.cycle],
        days: daysBetween(cf, ct),
        periodDays,
      });
      if (clipped.amountPaise === 0) continue;
      const negative = charge.kind === "discount" || charge.kind === "concession";
      lines.push({
        kind: charge.kind,
        description:
          clipped.kind === "rent"
            ? `${charge.description}, ${span(cf, ct)}`
            : `${charge.description}, ${span(cf, ct)} (${daysBetween(cf, ct)} of ${periodDays} days)`,
        amountPaise: negative ? -clipped.amountPaise : clipped.amountPaise,
        stayId: stay.id,
        stayChargeId: charge.id,
        periodFrom: cf,
        periodTo: ct,
        capped: false,
      });
    }
  }
  return { range: { from, to }, lines };
}

/**
 * The discount cap (spec F7.2, A84): discounts and concessions on one invoice can't exceed its
 * rent, proration, fee and extra lines. The excess is cut from the last negative lines, last
 * first, in the order the lines were made; a line that was cut is marked `capped`. The total is
 * therefore never negative.
 */
export function capDiscounts(lines: readonly PlannedLine[]): PlannedLine[] {
  const chargeable = lines
    .filter((l) => ["rent", "proration", "fee", "extra"].includes(l.kind))
    .reduce((sum, l) => sum + l.amountPaise, 0);
  const discounted = lines
    .filter((l) => NEGATIVE_KINDS.includes(l.kind))
    .reduce((sum, l) => sum - l.amountPaise, 0);
  let excess = discounted - chargeable;
  const result = lines.map((l) => ({ ...l }));
  for (let i = result.length - 1; i >= 0 && excess > 0; i -= 1) {
    const line = result[i]!;
    if (!NEGATIVE_KINDS.includes(line.kind)) continue;
    const cut = Math.min(excess, -line.amountPaise);
    if (cut > 0) {
      line.amountPaise += cut;
      line.capped = true;
      excess -= cut;
    }
  }
  return result;
}

export function sumLines(lines: readonly { amountPaise: number }[]): number {
  return lines.reduce((sum, l) => sum + l.amountPaise, 0);
}
