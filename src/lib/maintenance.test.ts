import { describe, expect, it } from "vitest";
import { ageLabel } from "@/lib/maintenance";

describe("ageLabel", () => {
  it("names the largest whole unit", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(ageLabel(ago(0), now)).toBe("just now");
    expect(ageLabel(ago(5), now)).toBe("5 min");
    expect(ageLabel(ago(180), now)).toBe("3 h");
    expect(ageLabel(ago(60 * 24 * 3), now)).toBe("3 d");
    expect(ageLabel(ago(-10), now)).toBe("just now");
  });
});
