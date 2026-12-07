import { describe, expect, it } from "vitest";
import { BED_CONDITIONS, bedState, type StayKind } from "./bed-state";

describe("bedState (AC8)", () => {
  const stays: StayKind[] = [undefined, null, "reserved", "occupied"];

  // The whole table: condition x stay → shown state.
  const TABLE: Record<(typeof BED_CONDITIONS)[number], Record<string, string>> = {
    ready: { none: "vacant", reserved: "reserved", occupied: "occupied" },
    cleaning: { none: "cleaning", reserved: "cleaning", occupied: "occupied" },
    maintenance: { none: "maintenance", reserved: "maintenance", occupied: "occupied" },
    blocked: { none: "blocked", reserved: "blocked", occupied: "blocked" },
  };

  it.each(BED_CONDITIONS.flatMap((c) => stays.map((s) => [c, s] as const)))(
    "%s with stay %s",
    (condition, stay) => {
      expect(bedState(condition, stay)).toBe(TABLE[condition][stay ?? "none"]);
    },
  );
});
