import { describe, expect, it } from "vitest";
import { fakeClock, systemClock, type Clock } from "./clock";

describe("Clock", () => {
  // AC12
  it("system and fake clocks share one interface", () => {
    const clocks: Clock[] = [systemClock, fakeClock("2026-01-01T00:00:00Z")];
    for (const clock of clocks) expect(clock.now()).toBeInstanceOf(Date);
  });

  // AC12
  it("the system clock reads real time", () => {
    const before = Date.now();
    const now = systemClock.now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  // AC12
  it("the fake clock stands still until set or advanced", () => {
    const clock = fakeClock("2026-03-31T18:29:59Z");
    expect(clock.now().toISOString()).toBe("2026-03-31T18:29:59.000Z");
    clock.advance(1000);
    expect(clock.now().toISOString()).toBe("2026-03-31T18:30:00.000Z");
    clock.set("2027-01-01T00:00:00Z");
    expect(clock.now().toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  // AC12: callers can't move the clock by mutating the Date they were given.
  it("returns a fresh Date each call", () => {
    const clock = fakeClock("2026-03-31T00:00:00Z");
    clock.now().setFullYear(1999);
    expect(clock.now().getUTCFullYear()).toBe(2026);
  });

  // AC12
  it("rejects an invalid instant", () => {
    expect(() => fakeClock("not a date")).toThrow(RangeError);
  });
});
