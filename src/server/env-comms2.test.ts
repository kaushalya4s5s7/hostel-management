import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

/** The configuration keys of communications part 2 (R65: asserted here, not in env.test.ts). */
describe("communications part 2 configuration", () => {
  // AC1
  it("reads MAIL_DISPATCH_BATCH, 30 by default, a positive integer", () => {
    expect(parseEnv(valid).MAIL_DISPATCH_BATCH).toBe(30);
    expect(parseEnv({ ...valid, MAIL_DISPATCH_BATCH: "5" }).MAIL_DISPATCH_BATCH).toBe(5);
    for (const bad of ["0", "-1", "x", "1.5"]) {
      expect(() => parseEnv({ ...valid, MAIL_DISPATCH_BATCH: bad })).toThrow(/MAIL_DISPATCH_BATCH/);
    }
  });
});
