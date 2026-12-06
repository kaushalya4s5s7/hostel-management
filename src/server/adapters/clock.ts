/**
 * The only source of "now" for business code (ADR-018). Production uses `systemClock`; tests
 * inject `fakeClock` so time-based rules (hold expiry, due dates, reminders) are deterministic.
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export interface FakeClock extends Clock {
  set(instant: Date | string): void;
  advance(milliseconds: number): void;
}

function toMillis(instant: Date | string): number {
  const millis = new Date(instant).getTime();
  if (Number.isNaN(millis)) throw new RangeError("fakeClock: invalid instant");
  return millis;
}

/** A clock that stands still until moved. Each `now()` returns a fresh `Date`. */
export function fakeClock(start: Date | string): FakeClock {
  let current = toMillis(start);
  return {
    now: () => new Date(current),
    set: (instant) => {
      current = toMillis(instant);
    },
    advance: (milliseconds) => {
      current += milliseconds;
    },
  };
}
