import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

/** The billing feature's configuration keys (billing-01, billing-03, billing-05; ADR-023). */
describe("billing configuration", () => {
  // AC2: the job runner's secret and limits.
  it("reads the job runner keys, bounded, with their defaults", () => {
    const defaults = parseEnv(valid);
    expect(defaults.JOB_RUNNER_SECRET).toBeUndefined();
    expect([
      defaults.JOB_BATCH_SECONDS,
      defaults.JOB_KICK_SECONDS,
      defaults.JOB_MAX_ATTEMPTS,
    ]).toEqual([40, 10, 5]);
    const secret = "x".repeat(32);
    expect(parseEnv({ ...valid, JOB_RUNNER_SECRET: secret }).JOB_RUNNER_SECRET).toBe(secret);
    expect(() => parseEnv({ ...valid, JOB_RUNNER_SECRET: "short" })).toThrow(
      /JOB_RUNNER_SECRET: must be at least 32 characters/,
    );
    const env = parseEnv({
      ...valid,
      JOB_BATCH_SECONDS: "30",
      JOB_KICK_SECONDS: "5",
      JOB_MAX_ATTEMPTS: "3",
    });
    expect([env.JOB_BATCH_SECONDS, env.JOB_KICK_SECONDS, env.JOB_MAX_ATTEMPTS]).toEqual([30, 5, 3]);
    for (const [key, bad] of [
      ["JOB_BATCH_SECONDS", "4"],
      ["JOB_BATCH_SECONDS", "51"],
      ["JOB_KICK_SECONDS", "0"],
      ["JOB_KICK_SECONDS", "21"],
      ["JOB_MAX_ATTEMPTS", "21"],
      ["JOB_MAX_ATTEMPTS", "x"],
    ] as const) {
      expect(() => parseEnv({ ...valid, [key]: bad })).toThrow(new RegExp(key));
    }
  });

  // AC9: the residents billed per transaction.
  it("reads BILLING_CHUNK_SIZE, 1 to 2000, 500 by default", () => {
    expect(parseEnv(valid).BILLING_CHUNK_SIZE).toBe(500);
    expect(parseEnv({ ...valid, BILLING_CHUNK_SIZE: "2" }).BILLING_CHUNK_SIZE).toBe(2);
    for (const bad of ["0", "2001", "x", "1.5"]) {
      expect(() => parseEnv({ ...valid, BILLING_CHUNK_SIZE: bad })).toThrow(/BILLING_CHUNK_SIZE/);
    }
  });

  // AC16: the amount at which a correction needs a second approver.
  it("reads APPROVAL_THRESHOLD_PAISE as whole paise, ₹25,000 by default, 0 allowed", () => {
    expect(parseEnv(valid).APPROVAL_THRESHOLD_PAISE).toBe(2_500_000);
    expect(parseEnv({ ...valid, APPROVAL_THRESHOLD_PAISE: "0" }).APPROVAL_THRESHOLD_PAISE).toBe(0);
    expect(parseEnv({ ...valid, APPROVAL_THRESHOLD_PAISE: "100" }).APPROVAL_THRESHOLD_PAISE).toBe(
      100,
    );
    for (const bad of ["-1", "1.5", "x", "007", "1e3"]) {
      expect(() => parseEnv({ ...valid, APPROVAL_THRESHOLD_PAISE: bad })).toThrow(
        /APPROVAL_THRESHOLD_PAISE/,
      );
    }
  });

  // AC2: the secret is required in production only.
  it("requires JOB_RUNNER_SECRET when APP_ENV=production", () => {
    const production = {
      ...valid,
      DATABASE_URL: "postgres://u:p@h:5432/d?sslmode=verify-full",
      APP_ENV: "production",
      // The demo: the only production setup that may keep the simulated provider.
      DEMO_MODE: "true",
      BETTER_AUTH_URL: "https://hostel.example",
      STORAGE_BACKEND: "s3",
      S3_BUCKET: "hostel-docs-test",
      MAIL_BACKEND: "ses",
      MAIL_FROM: "no-reply@hostel.example",
    };
    expect(() => parseEnv({ ...production, PAYMENT_WEBHOOK_SECRET: "w".repeat(40) })).toThrow(
      /JOB_RUNNER_SECRET: is required when APP_ENV=production/,
    );
    expect(
      parseEnv({
        ...production,
        JOB_RUNNER_SECRET: "y".repeat(40),
        PAYMENT_WEBHOOK_SECRET: "w".repeat(40),
      }).APP_ENV,
    ).toBe("production");
  });
});
