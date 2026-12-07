import { daysBetween, maxDate, minDate } from "./dates";
import { roundHalfUp } from "./proration";

/*
 * Credits for an ended stay (spec "Credits for an ended stay", A82, F7.4): when a transfer ends a
 * stay in the middle of a period that was already invoiced, the days after its end are credited.
 * Pure: the engine loads the billed lines and applies the result.
 */

/** A billed line of the ended stay, on a live cycle invoice. */
export interface BilledLine {
  invoiceId: string;
  kind: string;
  description: string;
  /** Signed paise as billed (a discount is negative). */
  amountPaise: number;
  stayId: string;
  stayChargeId: string | null;
  periodFrom: string;
  periodTo: string;
}

export interface CreditLine {
  invoiceId: string;
  kind: string;
  description: string;
  /** The opposite sign of the billed line, for the credited days only. */
  amountPaise: number;
  stayId: string;
  stayChargeId: string | null;
  periodFrom: string;
  periodTo: string;
}

/**
 * The credit lines for the days `[end, coverage)` of a stay: each billed line that reaches into
 * those days is mirrored over the overlap, pro rata: `−round_half_up(line × overlap / line days)`
 * (the sign flipped for a negative line), so a credit never exceeds what was billed for the same
 * days. Lines come out in the order given, which is the order they were billed.
 */
export function creditLines(
  lines: readonly BilledLine[],
  end: string,
  coverage: string,
): CreditLine[] {
  const credits: CreditLine[] = [];
  for (const line of lines) {
    const from = maxDate(line.periodFrom, end);
    const to = minDate(line.periodTo, coverage);
    if (from >= to) continue;
    const credited = roundHalfUp(
      Math.abs(line.amountPaise),
      daysBetween(from, to),
      daysBetween(line.periodFrom, line.periodTo),
    );
    if (credited === 0) continue;
    credits.push({
      invoiceId: line.invoiceId,
      kind: line.kind,
      description: line.description,
      amountPaise: line.amountPaise > 0 ? -credited : credited,
      stayId: line.stayId,
      stayChargeId: line.stayChargeId,
      periodFrom: from,
      periodTo: to,
    });
  }
  return credits;
}

/**
 * Clamps the credit on one invoice so its adjusted total (the invoice's total plus its live
 * adjustments, plus this credit) stays at or above 0 (A85): the excess is taken off the last
 * credit lines that reduce the total, last first. Lines that reach 0 are dropped.
 */
export function clampCredit(
  lines: readonly CreditLine[],
  adjustedTotalPaise: number,
): CreditLine[] {
  const result = lines.map((line) => ({ ...line }));
  let shortfall = -(adjustedTotalPaise + result.reduce((sum, line) => sum + line.amountPaise, 0));
  for (let i = result.length - 1; i >= 0 && shortfall > 0; i -= 1) {
    const line = result[i]!;
    if (line.amountPaise >= 0) continue;
    const give = Math.min(shortfall, -line.amountPaise);
    line.amountPaise += give;
    shortfall -= give;
  }
  return result.filter((line) => line.amountPaise !== 0);
}
