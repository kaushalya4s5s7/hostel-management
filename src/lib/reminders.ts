/*
 * Dues reminder stages (spec communications-part-2, A150): days relative to an invoice's due
 * date, and which stage is current on a given day. Pure: no server imports, so the sweep, the
 * invoice panel and the tests share one rule. Dates are `YYYY-MM-DD` calendar dates in the
 * invoice property's time zone (ADR-018).
 */

/** The fixed titles of a reminder, by the sign of its stage (never an amount or a name). */
export const REMINDER_TITLES = {
  before: "A payment is due soon",
  on: "A payment is due today",
  after: "A payment is overdue",
} as const;

export function reminderTitle(offset: number): string {
  if (offset < 0) return REMINDER_TITLES.before;
  if (offset === 0) return REMINDER_TITLES.on;
  return REMINDER_TITLES.after;
}

const DAY_MS = 86_400_000;

/** A calendar date moved by whole days. */
export function addDays(date: string, days: number): string {
  const moved = new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);
  return moved.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The day a stage falls on. */
export function stageDate(dueDate: string, offset: number): string {
  return addDays(dueDate, offset);
}

/**
 * The stage to send today: the largest offset whose day has come, and only while it is at most
 * `catchUpDays` days old (a runner that was down still sends; an old overdue invoice gets no
 * burst of past reminders). `null` before the first stage or after the catch-up window.
 */
export function currentStage(
  dueDate: string,
  today: string,
  offsets: readonly number[],
  catchUpDays: number,
): number | null {
  let current: number | null = null;
  for (const offset of offsets) {
    if (stageDate(dueDate, offset) <= today && (current === null || offset > current)) {
      current = offset;
    }
  }
  if (current === null) return null;
  return daysBetween(stageDate(dueDate, current), today) <= catchUpDays ? current : null;
}

/** Parses `DUES_REMINDER_OFFSETS` (`-3,0,3`): 1 to 5 distinct integers in −30…30, ascending. */
export function parseReminderOffsets(raw: string): number[] | null {
  if (!/^\s*-?\d+(\s*,\s*-?\d+)*\s*$/.test(raw)) return null;
  const offsets = raw.split(",").map((part) => Number(part.trim()));
  if (offsets.length < 1 || offsets.length > 5) return null;
  if (new Set(offsets).size !== offsets.length) return null;
  if (offsets.some((offset) => !Number.isInteger(offset) || offset < -30 || offset > 30)) {
    return null;
  }
  return offsets.sort((a, b) => a - b);
}

/** Why a stage that has passed has no reminder, as it holds now (never for a missed day). */
export type NotSentReason = "NO_PORTAL_ACCOUNT" | "VOID" | "NOT_DUE";

export const NOT_SENT_LABELS: Record<NotSentReason, string> = {
  NO_PORTAL_ACCOUNT: "No portal account",
  VOID: "Void",
  NOT_DUE: "Nothing left to pay",
};
