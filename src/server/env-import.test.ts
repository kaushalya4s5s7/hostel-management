import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

/** The bulk-import feature's configuration keys (bulk-import-01, bulk-import-02; AC16). */
describe("bulk-import configuration", () => {
  // AC16
  it("reads the four import limits with their defaults", () => {
    const env = parseEnv(valid);
    expect([
      env.IMPORT_MAX_ROWS,
      env.IMPORT_MAX_BYTES,
      env.IMPORT_MAX_UNCOMPRESSED_BYTES,
      env.IMPORT_CHUNK_ROWS,
    ]).toEqual([25_000, 5_242_880, 52_428_800, 1000]);
  });

  // AC16
  it("takes values within their bounds", () => {
    const env = parseEnv({
      ...valid,
      IMPORT_MAX_ROWS: "100",
      IMPORT_MAX_BYTES: "2048",
      IMPORT_MAX_UNCOMPRESSED_BYTES: "4096",
      IMPORT_CHUNK_ROWS: "2",
    });
    expect([
      env.IMPORT_MAX_ROWS,
      env.IMPORT_MAX_BYTES,
      env.IMPORT_MAX_UNCOMPRESSED_BYTES,
      env.IMPORT_CHUNK_ROWS,
    ]).toEqual([100, 2048, 4096, 2]);
    expect(parseEnv({ ...valid, IMPORT_CHUNK_ROWS: "5000" }).IMPORT_CHUNK_ROWS).toBe(5000);
  });

  // AC16
  it("refuses a value outside its bounds or not a whole number", () => {
    for (const [key, bad] of [
      ["IMPORT_MAX_ROWS", "0"],
      ["IMPORT_MAX_ROWS", "100001"],
      ["IMPORT_MAX_BYTES", "1023"],
      ["IMPORT_MAX_BYTES", "52428801"],
      ["IMPORT_MAX_UNCOMPRESSED_BYTES", "1023"],
      ["IMPORT_MAX_UNCOMPRESSED_BYTES", "524288001"],
      ["IMPORT_CHUNK_ROWS", "0"],
      ["IMPORT_CHUNK_ROWS", "5001"],
      ["IMPORT_CHUNK_ROWS", "x"],
      ["IMPORT_CHUNK_ROWS", "1.5"],
    ] as const) {
      expect(() => parseEnv({ ...valid, [key]: bad }), `${key}=${bad}`).toThrow(new RegExp(key));
    }
  });
});
