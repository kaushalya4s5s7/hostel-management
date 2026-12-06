import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { envKeys, parseEnv } from "./env";

const valid = { DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel" };

function errorOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a throw");
}

describe("parseEnv", () => {
  // AC1
  it("names a missing required variable", () => {
    const error = errorOf(() => parseEnv({}));
    expect(error.message).toContain("DATABASE_URL");
  });

  // AC1
  it("treats an empty value as missing", () => {
    const error = errorOf(() => parseEnv({ DATABASE_URL: "" }));
    expect(error.message).toContain("DATABASE_URL");
  });

  // AC1
  it("names a malformed variable without printing its value", () => {
    const secretish = "mysql://root:hunter2-super-secret@db/x";
    const error = errorOf(() => parseEnv({ DATABASE_URL: secretish }));
    expect(error.message).toContain("DATABASE_URL");
    expect(error.message).not.toContain("hunter2");
    expect(error.message).not.toContain(secretish);
  });

  // AC1
  it("does not print the value of any invalid variable", () => {
    const error = errorOf(() =>
      parseEnv({ ...valid, APP_ENV: "staging-x9", DB_POOL_MAX: "lots-77" }),
    );
    expect(error.message).toContain("APP_ENV");
    expect(error.message).toContain("DB_POOL_MAX");
    expect(error.message).not.toContain("staging-x9");
    expect(error.message).not.toContain("lots-77");
  });

  // AC1
  it("returns typed values with the documented defaults (doc 09 §9.5)", () => {
    const env = parseEnv(valid);
    expect(env).toEqual({
      DATABASE_URL: valid.DATABASE_URL,
      APP_ENV: "development",
      LOG_LEVEL: "info",
      DB_POOL_MAX: 3,
      PAGE_SIZE: 20,
      MAX_PAGE_SIZE: 100,
    });
  });

  // AC1
  it("coerces numeric variables and rejects non-positive or fractional ones", () => {
    expect(parseEnv({ ...valid, DB_POOL_MAX: "5" }).DB_POOL_MAX).toBe(5);
    for (const bad of ["0", "-1", "2.5", "abc"]) {
      expect(() => parseEnv({ ...valid, DB_POOL_MAX: bad })).toThrow(/DB_POOL_MAX/);
    }
  });

  // AC1
  it("says 'is required' only for a missing variable, and names the rule otherwise", () => {
    expect(errorOf(() => parseEnv({})).message).toMatch(/DATABASE_URL: is required/);
    const error = errorOf(() => parseEnv({ ...valid, DB_POOL_MAX: "2.5", PAGE_SIZE: "abc" }));
    expect(error.message).toMatch(/DB_POOL_MAX: must be a positive integer/);
    expect(error.message).toMatch(/PAGE_SIZE: must be a positive integer/);
  });

  // AC1
  it("rejects a default page size larger than the maximum", () => {
    expect(() => parseEnv({ ...valid, PAGE_SIZE: "200", MAX_PAGE_SIZE: "100" })).toThrow(
      /PAGE_SIZE/,
    );
  });

  // AC1
  it("accepts postgresql:// as well as postgres://", () => {
    const url = "postgresql://u:p@h:5432/d?sslmode=verify-full";
    expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });
});

describe(".env.example", () => {
  const lines = readFileSync(".env.example", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  // AC2
  it("lists exactly the variables the schema declares", () => {
    const keys = lines.map((line) => line.split("=")[0]);
    expect([...keys].sort()).toEqual([...envKeys].sort());
  });

  // AC2
  it("has no values", () => {
    for (const line of lines) {
      expect(line).toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
  });
});
