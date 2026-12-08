import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

const razorpay = {
  ...valid,
  PAYMENT_PROVIDER: "razorpay",
  RAZORPAY_KEY_ID: "rzp_test_abc123",
  RAZORPAY_KEY_SECRET: "secret",
  PAYMENT_WEBHOOK_SECRET: "w".repeat(40),
};

/** The payments feature's configuration keys (payments-and-ledger-03 to 05; ADR-009, ADR-025). */
describe("payments configuration", () => {
  // AC17
  it("defaults to the simulated provider with its limits", () => {
    const env = parseEnv(valid);
    expect(env.PAYMENT_PROVIDER).toBe("simulated");
    expect(env.PAYMENT_WEBHOOK_SECRET).toBeUndefined();
    expect([
      env.ONLINE_PAYMENT_EXPIRY_MINUTES,
      env.PAYMENT_CLAIMS_MAX_PENDING,
      env.SETTLEMENT_EXPECTED_DAYS,
    ]).toEqual([30, 3, 3]);
  });

  it("bounds the limits and the secret", () => {
    expect(() => parseEnv({ ...valid, ONLINE_PAYMENT_EXPIRY_MINUTES: "5" })).toThrow(
      /ONLINE_PAYMENT_EXPIRY_MINUTES/,
    );
    expect(() => parseEnv({ ...valid, PAYMENT_WEBHOOK_SECRET: "short" })).toThrow(
      /PAYMENT_WEBHOOK_SECRET: must be at least 32 characters/,
    );
    expect(parseEnv({ ...valid, PAYMENT_CLAIMS_MAX_PENDING: "5" }).PAYMENT_CLAIMS_MAX_PENDING).toBe(
      5,
    );
  });

  // AC17
  it("fails at boot when razorpay is selected without its keys or secret", () => {
    expect(parseEnv(razorpay).PAYMENT_PROVIDER).toBe("razorpay");
    for (const key of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "PAYMENT_WEBHOOK_SECRET"]) {
      const rest = Object.fromEntries(Object.entries(razorpay).filter(([name]) => name !== key));
      expect(() => parseEnv(rest)).toThrow(
        new RegExp(`${key}: is required when PAYMENT_PROVIDER=razorpay`),
      );
    }
  });

  // AC17
  it("refuses a key that is not a test key", () => {
    expect(() => parseEnv({ ...razorpay, RAZORPAY_KEY_ID: "rzp_live_abc123" })).toThrow(
      /RAZORPAY_KEY_ID: must be a test key/,
    );
  });

  // AC17
  it("requires the webhook secret in production whatever the provider", () => {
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
      JOB_RUNNER_SECRET: "y".repeat(40),
    };
    expect(() => parseEnv(production)).toThrow(
      /PAYMENT_WEBHOOK_SECRET: is required when APP_ENV=production/,
    );
    expect(parseEnv({ ...production, PAYMENT_WEBHOOK_SECRET: "w".repeat(40) }).APP_ENV).toBe(
      "production",
    );
  });

  // AC17
  it("has a sandbox script that verify.sh does not call", () => {
    const scripts = (
      JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }
    ).scripts;
    expect(scripts["sandbox:razorpay"]).toContain("scripts/sandbox-razorpay.ts");
    expect(readFileSync("scripts/verify.sh", "utf8")).not.toContain("sandbox");
  });
});
