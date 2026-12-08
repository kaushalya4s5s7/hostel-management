import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const production = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@db.example:5432/hostel?sslmode=verify-full",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
  APP_ENV: "production",
  BETTER_AUTH_URL: "https://hostel.example",
  STORAGE_BACKEND: "s3",
  S3_BUCKET: "hostel-docs-test",
  MAIL_BACKEND: "ses",
  MAIL_FROM: "no-reply@hostel.example",
  JOB_RUNNER_SECRET: "y".repeat(40),
  PAYMENT_WEBHOOK_SECRET: "w".repeat(40),
};
const razorpay = {
  PAYMENT_PROVIDER: "razorpay",
  RAZORPAY_KEY_ID: "rzp_test_abc123",
  RAZORPAY_KEY_SECRET: "secret",
};
const REFUSED = /PAYMENT_PROVIDER: must be razorpay when APP_ENV=production, unless DEMO_MODE=true/;

/** review-round-1 AC1 (TD173): no simulated payments in production outside the demo. */
describe("the simulated payment provider in production", () => {
  // AC1
  it("is refused when the provider is unset or simulated and demo mode is off", () => {
    expect(() => parseEnv(production)).toThrow(REFUSED);
    expect(() => parseEnv({ ...production, PAYMENT_PROVIDER: "simulated" })).toThrow(REFUSED);
    expect(() =>
      parseEnv({ ...production, PAYMENT_PROVIDER: "simulated", DEMO_MODE: "false" }),
    ).toThrow(REFUSED);
  });

  // AC1
  it("is accepted on the demo", () => {
    const env = parseEnv({ ...production, DEMO_MODE: "true" });
    expect([env.PAYMENT_PROVIDER, env.DEMO_MODE]).toEqual(["simulated", true]);
  });

  // AC1
  it("does not concern razorpay, whatever demo mode is", () => {
    expect(parseEnv({ ...production, ...razorpay }).PAYMENT_PROVIDER).toBe("razorpay");
    expect(parseEnv({ ...production, ...razorpay, DEMO_MODE: "true" }).PAYMENT_PROVIDER).toBe(
      "razorpay",
    );
  });

  // AC1
  it("changes nothing outside production", () => {
    for (const APP_ENV of ["development", "test"]) {
      expect(parseEnv({ ...production, APP_ENV }).PAYMENT_PROVIDER).toBe("simulated");
    }
  });
});
