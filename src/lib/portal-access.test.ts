import { describe, expect, it } from "vitest";
import { addDays, portalAccessOf } from "./portal-access";

const base = {
  lastExitDate: "2027-01-31",
  retentionDays: 90,
  timezone: "Asia/Kolkata",
};
const at = (iso: string) => new Date(iso);

describe("portalAccessOf (AC2)", () => {
  // AC2
  it("is current for prospect, active, notice and a membership without a record", () => {
    for (const status of ["prospect", "active", "notice", null] as const) {
      expect(portalAccessOf({ ...base, status, now: at("2030-01-01T00:00:00Z") })).toEqual({
        access: "current",
      });
    }
  });

  // AC2
  it("is former through 30 Apr and ended from 1 May for exit 31 Jan and 90 days", () => {
    const input = { ...base, status: "checked_out" as const };
    expect(portalAccessOf({ ...input, now: at("2027-04-30T10:00:00Z") })).toEqual({
      access: "former",
      exitDate: "2027-01-31",
      accessUntil: "2027-05-01",
    });
    expect(portalAccessOf({ ...input, now: at("2027-05-01T10:00:00Z") }).access).toBe("ended");
  });

  // AC2
  it("decides the day in the property's time zone", () => {
    const input = { ...base, status: "checked_out" as const };
    // 30 Apr 20:00 UTC is already 1 May 01:30 in Kolkata.
    expect(portalAccessOf({ ...input, now: at("2027-04-30T20:00:00Z") }).access).toBe("ended");
    expect(
      portalAccessOf({
        ...input,
        timezone: "America/Los_Angeles",
        now: at("2027-04-30T20:00:00Z"),
      }).access,
    ).toBe("former");
  });

  // AC2
  it("is ended on the exit date itself with retention 0", () => {
    const input = { ...base, status: "checked_out" as const, retentionDays: 0 };
    expect(portalAccessOf({ ...input, now: at("2027-01-31T10:00:00Z") }).access).toBe("ended");
  });

  // AC2
  it("is former again when the retention grows to 200 days", () => {
    const input = { ...base, status: "checked_out" as const, now: at("2027-05-01T10:00:00Z") };
    expect(portalAccessOf(input).access).toBe("ended");
    expect(portalAccessOf({ ...input, retentionDays: 200 }).access).toBe("former");
  });

  // AC2
  it("is ended when checked out without an ended stay", () => {
    expect(
      portalAccessOf({
        status: "checked_out",
        lastExitDate: null,
        retentionDays: null,
        timezone: null,
        now: at("2027-02-01T00:00:00Z"),
      }),
    ).toEqual({ access: "ended" });
  });

  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-31", 90)).toBe("2027-05-01");
  });
});
