import { describe, expect, it } from "vitest";
import { addDays, currentStage, parseReminderOffsets, reminderTitle, stageDate } from "./reminders";

const OFFSETS = [-3, 0, 3];

describe("currentStage", () => {
  // AC5
  it("is none before the first stage and the largest stage whose day has come after it", () => {
    expect(currentStage("2027-01-14", "2027-01-10", OFFSETS, 2)).toBeNull();
    expect(currentStage("2027-01-13", "2027-01-10", OFFSETS, 2)).toBe(-3);
    expect(currentStage("2027-01-12", "2027-01-10", OFFSETS, 2)).toBe(-3);
    expect(currentStage("2027-01-10", "2027-01-10", OFFSETS, 2)).toBe(0);
    expect(currentStage("2027-01-07", "2027-01-10", OFFSETS, 2)).toBe(3);
  });

  // AC5
  it("sends a stage up to the catch-up days late, and nothing after that", () => {
    // due D-1: stage 0 was yesterday (sent then), stage +3 is D+2.
    expect(currentStage("2027-01-09", "2027-01-10", OFFSETS, 2)).toBe(0);
    expect(currentStage("2027-01-09", "2027-01-12", OFFSETS, 2)).toBe(3);
    // due D-10: stage +3 was D-7, more than 2 days ago.
    expect(currentStage("2026-12-31", "2027-01-10", OFFSETS, 2)).toBeNull();
    expect(currentStage("2027-01-10", "2027-01-12", OFFSETS, 2)).toBe(0);
    expect(currentStage("2027-01-10", "2027-01-13", OFFSETS, 2)).toBe(3);
    expect(currentStage("2027-01-10", "2027-01-17", OFFSETS, 2)).toBeNull();
    expect(currentStage("2027-01-10", "2027-01-12", OFFSETS, 1)).toBeNull();
  });

  it("never returns an earlier stage after a later one", () => {
    // Missed D and D+1: on D+3 the answer is +3, not 0.
    expect(currentStage("2027-01-10", "2027-01-13", OFFSETS, 5)).toBe(3);
  });

  it("works across month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(stageDate("2027-03-01", -3)).toBe("2027-02-26");
    expect(currentStage("2026-12-31", "2027-01-03", OFFSETS, 2)).toBe(3);
  });
});

describe("reminderTitle", () => {
  it("is fixed by the sign of the stage", () => {
    expect(reminderTitle(-3)).toBe("A payment is due soon");
    expect(reminderTitle(0)).toBe("A payment is due today");
    expect(reminderTitle(3)).toBe("A payment is overdue");
  });
});

describe("parseReminderOffsets", () => {
  it("accepts 1 to 5 distinct integers in -30..30 and sorts them", () => {
    expect(parseReminderOffsets("-3,0,3")).toEqual([-3, 0, 3]);
    expect(parseReminderOffsets("3, -7 ,0")).toEqual([-7, 0, 3]);
    expect(parseReminderOffsets("0")).toEqual([0]);
    expect(parseReminderOffsets("-30,30")).toEqual([-30, 30]);
  });

  it("refuses anything else", () => {
    for (const bad of ["", "x", "1,1", "-31", "31", "1,2,3,4,5,6", "1.5", "1,,2", "1;2"]) {
      expect(parseReminderOffsets(bad)).toBeNull();
    }
  });
});
