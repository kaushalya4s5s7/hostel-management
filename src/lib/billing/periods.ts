import { dateInMonth, minDate, monthIndex, parseDate } from "./dates";

/** A stay's billing cycle (allocation snapshot) and the months each period covers. */
export type Cycle = "monthly" | "quarterly" | "semester" | "annual";
export const CYCLE_MONTHS: Readonly<Record<Cycle, number>> = {
  monthly: 1,
  quarterly: 3,
  semester: 6,
  annual: 12,
};

/** What fixes the periods of a stay: its cycle, the property's billing day and cycle start month. */
export interface PeriodRules {
  cycle: Cycle;
  /** 1 to 28 (properties.billing_day). */
  billingDay: number;
  /** 1 to 12 (billing_settings.cycle_start_month): the month quarterly, semester and annual periods count from. */
  cycleStartMonth: number;
}

/** `[start, end)`: the period's first day and the first day of the next period. */
export interface Period {
  start: string;
  end: string;
}

function positiveMod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/** The latest billing-day date on or before `date`, as a month index. */
function monthlyAnchor(date: string, billingDay: number): number {
  const { day } = parseDate(date);
  const index = monthIndex(date);
  return day >= billingDay ? index : index - 1;
}

/**
 * The billing period of a cycle that contains `date`. Monthly periods run from the billing day
 * of one month to the same day of the next. Quarterly, semester and annual periods start on the
 * billing day of the months counted from the cycle start month in steps of 3, 6 or 12: with
 * January and billing day 1, quarters are Jan/Apr/Jul/Oct, semesters Jan–Jun and Jul–Dec, and
 * the year is the calendar year.
 */
export function periodContaining(date: string, rules: PeriodRules): Period {
  const step = CYCLE_MONTHS[rules.cycle];
  const monthly = monthlyAnchor(date, rules.billingDay);
  const remainder = positiveMod(rules.cycleStartMonth - 1, step);
  const anchor = monthly - positiveMod(monthly - remainder, step);
  return {
    start: dateInMonth(anchor, rules.billingDay),
    end: dateInMonth(anchor + step, rules.billingDay),
  };
}

export function isBillingDay(date: string, billingDay: number): boolean {
  return parseDate(date).day === billingDay;
}

/** The first billing-day date after `date` (the property's monthly grid). */
export function nextBillingDay(date: string, billingDay: number): string {
  return dateInMonth(monthlyAnchor(date, billingDay) + 1, billingDay);
}

export interface Piece {
  /** The period the days belong to. */
  period: Period;
  /** The days billed, `[from, to)`, inside the period. */
  from: string;
  to: string;
  /** The whole period. */
  full: boolean;
}

/** Splits `[from, to)` at the stay's period boundaries; a piece covering its period is `full`. */
export function splitByPeriods(from: string, to: string, rules: PeriodRules): Piece[] {
  const pieces: Piece[] = [];
  let cursor = from;
  while (cursor < to) {
    const period = periodContaining(cursor, rules);
    const end = minDate(period.end, to);
    pieces.push({
      period,
      from: cursor,
      to: end,
      full: cursor === period.start && end === period.end,
    });
    cursor = end;
  }
  return pieces;
}

/**
 * Where a run bills a stay up to: the end of the stay's own period that contains the run's
 * period start, or the stay's end (exclusive) when that is earlier.
 */
export function targetFor(periodStart: string, stayEnd: string | null, rules: PeriodRules): string {
  const end = periodContaining(periodStart, rules).end;
  return stayEnd === null ? end : minDate(end, stayEnd);
}
