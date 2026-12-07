import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

/**
 * The dashboard-and-reports configuration keys (R65: kept out of the shared `env.test.ts` until
 * the coordinator merges the wave).
 */
describe("dashboard-and-reports configuration", () => {
  // AC3
  it("reads DASHBOARD_WINDOW_DAYS, 1 to 31, 7 by default", () => {
    expect(parseEnv(valid).DASHBOARD_WINDOW_DAYS).toBe(7);
    expect(parseEnv({ ...valid, DASHBOARD_WINDOW_DAYS: "1" }).DASHBOARD_WINDOW_DAYS).toBe(1);
    expect(parseEnv({ ...valid, DASHBOARD_WINDOW_DAYS: "31" }).DASHBOARD_WINDOW_DAYS).toBe(31);
    for (const bad of ["0", "32", "x", "1.5"]) {
      expect(() => parseEnv({ ...valid, DASHBOARD_WINDOW_DAYS: bad })).toThrow(
        /DASHBOARD_WINDOW_DAYS/,
      );
    }
  });

  // AC14, AC15
  it("reads the export limits with their defaults and bounds", () => {
    const env = parseEnv(valid);
    expect([env.EXPORT_MAX_ROWS, env.EXPORT_PDF_MAX_ROWS, env.EXPORT_KEEP_DAYS]).toEqual([
      250_000, 2000, 7,
    ]);
    expect(parseEnv({ ...valid, EXPORT_PDF_MAX_ROWS: "10000" }).EXPORT_PDF_MAX_ROWS).toBe(10_000);
    expect(parseEnv({ ...valid, EXPORT_KEEP_DAYS: "30" }).EXPORT_KEEP_DAYS).toBe(30);
    for (const [key, bad] of [
      ["EXPORT_MAX_ROWS", "0"],
      ["EXPORT_PDF_MAX_ROWS", "0"],
      ["EXPORT_PDF_MAX_ROWS", "10001"],
      ["EXPORT_KEEP_DAYS", "0"],
      ["EXPORT_KEEP_DAYS", "31"],
    ] as const) {
      expect(() => parseEnv({ ...valid, [key]: bad })).toThrow(new RegExp(key));
    }
  });
});
