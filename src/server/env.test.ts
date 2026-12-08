import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { envKeys, parseEnv } from "./env";

const AUTH_SECRET = "test-only-secret-0123456789abcdef-xyz";
const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: AUTH_SECRET,
};
/** What production needs beyond `valid`: verified TLS, SES mail, the public URL and S3. */
const productionExtras = {
  BETTER_AUTH_URL: "https://hostel.example",
  STORAGE_BACKEND: "s3",
  S3_BUCKET: "hostel-docs-test",
  // billing: the scheduler's bearer secret is required in production (ADR-023).
  JOB_RUNNER_SECRET: "test-only-job-runner-secret-0123456789abcdef",
  // payments: the webhook secret is required in production (AC17).
  PAYMENT_WEBHOOK_SECRET: "test-only-payment-webhook-secret-0123456789",
  // The demo: the only production setup that may keep the simulated provider (TD173).
  DEMO_MODE: "true",
};
const sesMail = { MAIL_BACKEND: "ses", MAIL_FROM: "no-reply@hostel.example" };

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
      BETTER_AUTH_SECRET: AUTH_SECRET,
      APP_ENV: "development",
      LOG_LEVEL: "info",
      DB_POOL_MAX: 3,
      DB_STATEMENT_TIMEOUT_MS: 10000,
      PAGE_SIZE: 20,
      MAX_PAGE_SIZE: 100,
      MAX_BEDS_PER_ROOM: 20,
      MAIL_BACKEND: "capture",
      OTP_VALID_MINUTES: 10,
      INVITATION_VALID_DAYS: 7,
      OTP_MAX_ATTEMPTS: 3,
      SESSION_DAYS: 7,
      PRIVILEGED_SESSION_HOURS: 12,
      SIGN_IN_MAX_FAILURES: 5,
      SIGN_IN_WINDOW_MINUTES: 15,
      SIGN_IN_MAX_PER_IP: 30,
      SIGN_UP_MAX_PER_HOUR: 20,
      MFA_MAX_FAILURES: 10,
      MFA_LOCKOUT_MINUTES: 15,
      TRUSTED_PROXY_HOPS: 0,
      INVITE_ACCEPT_MAX_ATTEMPTS: 10,
      INVITE_ACCEPT_WINDOW_MINUTES: 15,
      TRIAL_DAYS: 14,
      GRACE_DAYS: 7,
      SUPPORT_ACCESS_MAX_HOURS: 72,
      DEMO_MODE: false,
      DEMO_RETIRED_KEEP_DAYS: 7,
      STORAGE_BACKEND: "local",
      AWS_REGION: "ap-south-1",
      MAX_UPLOAD_BYTES: 5242880,
      TICKET_MAX_PHOTOS: 3,
      TICKET_REOPEN_DAYS: 7,
      // billing
      JOB_BATCH_SECONDS: 40,
      JOB_KICK_SECONDS: 10,
      JOB_MAX_ATTEMPTS: 5,
      BILLING_CHUNK_SIZE: 500,
      APPROVAL_THRESHOLD_PAISE: 2500000,
      // communications
      ANNOUNCEMENT_MAX_RECIPIENTS: 20000,
      ANNOUNCEMENTS_PER_DAY: 20,
      ANNOUNCEMENT_EMAIL_BATCH: 30,
      MAIL_MAX_PER_SECOND: 10,
      MAIL_MAX_ATTEMPTS: 5,
      // subscriptions part 2
      ORG_EXPORT_MAX_ROWS: 500000,
      ORG_EXPORT_BUDGET_SECONDS: 40,
      ORG_EXPORT_MAX_PER_DAY: 5,
      ORG_EXPORT_KEEP_DAYS: 7,
      CLOSURE_RETENTION_DAYS: 30,
      // payments-and-ledger
      PAYMENT_PROVIDER: "simulated",
      ONLINE_PAYMENT_EXPIRY_MINUTES: 30,
      PAYMENT_CLAIMS_MAX_PENDING: 3,
      SETTLEMENT_EXPECTED_DAYS: 3,
      // communications part 2
      MAIL_DISPATCH_BATCH: 30,
      DUES_REMINDER_OFFSETS: [-3, 0, 3],
      DUES_REMINDER_HOUR_UTC: 4,
      DUES_REMINDER_CATCH_UP_DAYS: 2,
      DUES_REMINDER_CHUNK: 500,
      ANNOUNCEMENT_SCHEDULE_MAX_DAYS: 30,
      // dashboard-and-reports
      DASHBOARD_WINDOW_DAYS: 7,
      EXPORT_MAX_ROWS: 250000,
      EXPORT_PDF_MAX_ROWS: 2000,
      EXPORT_KEEP_DAYS: 7,
      // bulk-import
      IMPORT_MAX_ROWS: 25000,
      IMPORT_MAX_BYTES: 5242880,
      IMPORT_MAX_UNCOMPRESSED_BYTES: 52428800,
      IMPORT_CHUNK_ROWS: 1000,
    });
  });

  // AC18: the one-click demo is off unless DEMO_MODE is exactly "true".
  it("reads DEMO_MODE as a boolean, false by default, and refuses anything but true/false", () => {
    expect(parseEnv({ ...valid, DEMO_MODE: "true" }).DEMO_MODE).toBe(true);
    expect(parseEnv({ ...valid, DEMO_MODE: "false" }).DEMO_MODE).toBe(false);
    expect(parseEnv({ ...valid, DEMO_MODE: "" }).DEMO_MODE).toBe(false);
    for (const value of ["1", "yes", "TRUE", " true"]) {
      expect(() => parseEnv({ ...valid, DEMO_MODE: value })).toThrow(/DEMO_MODE/);
    }
  });

  // identity-and-access-07: the invitation acceptance limit is a limit, so it comes from env.
  it("reads INVITE_ACCEPT_MAX_ATTEMPTS and INVITE_ACCEPT_WINDOW_MINUTES as positive integers", () => {
    const env = parseEnv({
      ...valid,
      INVITE_ACCEPT_MAX_ATTEMPTS: "4",
      INVITE_ACCEPT_WINDOW_MINUTES: "30",
    });
    expect(env.INVITE_ACCEPT_MAX_ATTEMPTS).toBe(4);
    expect(env.INVITE_ACCEPT_WINDOW_MINUTES).toBe(30);
    expect(() => parseEnv({ ...valid, INVITE_ACCEPT_MAX_ATTEMPTS: "0" })).toThrow(
      /INVITE_ACCEPT_MAX_ATTEMPTS/,
    );
  });

  // AC17: the code and invitation validity windows are limits, so they come from env (doc 02 §2.8).
  it("reads OTP_VALID_MINUTES and INVITATION_VALID_DAYS as positive integers", () => {
    const env = parseEnv({ ...valid, OTP_VALID_MINUTES: "15", INVITATION_VALID_DAYS: "3" });
    expect(env.OTP_VALID_MINUTES).toBe(15);
    expect(env.INVITATION_VALID_DAYS).toBe(3);
    expect(() => parseEnv({ ...valid, OTP_VALID_MINUTES: "0" })).toThrow(/OTP_VALID_MINUTES/);
    expect(() => parseEnv({ ...valid, INVITATION_VALID_DAYS: "1.5" })).toThrow(
      /INVITATION_VALID_DAYS/,
    );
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

  // AC1 (review of foundation-01): a URL with the right scheme but no host is malformed.
  it.each(["postgres:SECRETX", "postgres:/SECRETX", "postgres://", "postgres:///db"])(
    "rejects a postgres URL without a host (%s)",
    (url) => {
      const error = errorOf(() => parseEnv({ DATABASE_URL: url }));
      expect(error.message).toMatch(/DATABASE_URL: must be a postgres:\/\/ URL with a host/);
      expect(error.message).not.toContain("SECRETX");
    },
  );

  // AC1: hex and exponent forms are not what an operator means by a count.
  it.each(["0x10", "1e3", " 5", "Infinity"])("rejects the number %j", (value) => {
    expect(() => parseEnv({ ...valid, DB_POOL_MAX: value })).toThrow(
      /DB_POOL_MAX: must be a positive integer/,
    );
  });

  // AC1: no input value, for any variable, reaches the message.
  it("never echoes any variable's value", () => {
    const bad = Object.fromEntries(envKeys.map((key) => [key, `LEAK-${key}-x y`]));
    const message = errorOf(() => parseEnv(bad)).message;
    for (const key of envKeys) {
      expect(message).toContain(key);
      expect(message).not.toContain(`LEAK-${key}`);
    }
  });

  // AC1
  it("rejects a default page size larger than the maximum", () => {
    expect(() => parseEnv({ ...valid, PAGE_SIZE: "200", MAX_PAGE_SIZE: "100" })).toThrow(
      /PAGE_SIZE: must not exceed MAX_PAGE_SIZE/,
    );
    // The default page size (20) against a smaller maximum: the rule, not "is required".
    expect(() => parseEnv({ ...valid, MAX_PAGE_SIZE: "10" })).toThrow(
      /PAGE_SIZE: must not exceed MAX_PAGE_SIZE/,
    );
  });

  // AC1
  it("accepts postgresql:// as well as postgres://", () => {
    const url = "postgresql://u:p@h:5432/d?sslmode=verify-full";
    expect(parseEnv({ ...valid, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  // AC18: production must verify the database server it talks to over the internet.
  it("requires sslmode=verify-full in production, and only there", () => {
    const local = "postgres://app_rw:LEAK@db.example:5432/hostel";
    const call = () =>
      parseEnv({ ...valid, ...productionExtras, DATABASE_URL: local, APP_ENV: "production" });
    expect(call).toThrow(/DATABASE_URL: must use sslmode=verify-full when APP_ENV=production/);
    expect(errorOf(call).message).not.toContain("LEAK");
    for (const mode of ["require", "verify-ca"]) {
      expect(() =>
        parseEnv({
          ...valid,
          ...productionExtras,
          DATABASE_URL: `${local}?sslmode=${mode}`,
          APP_ENV: "production",
        }),
      ).toThrow(/sslmode=verify-full/);
    }
    expect(
      parseEnv({
        ...valid,
        ...productionExtras,
        DATABASE_URL: `${local}?sslmode=verify-full`,
        APP_ENV: "production",
        ...sesMail,
      }).APP_ENV,
    ).toBe("production");
    expect(parseEnv({ ...valid, DATABASE_URL: local, APP_ENV: "test" }).APP_ENV).toBe("test");
  });

  // AC17: production sends real mail through SES; capture is for development and test.
  it("requires MAIL_BACKEND=ses in production, and only there", () => {
    const production = {
      ...valid,
      ...productionExtras,
      DATABASE_URL: `${valid.DATABASE_URL}?sslmode=verify-full`,
      APP_ENV: "production",
    };
    expect(() => parseEnv(production)).toThrow(/MAIL_BACKEND: must be ses when APP_ENV=production/);
    expect(() => parseEnv({ ...production, MAIL_BACKEND: "capture", MAIL_FROM: "a@b.in" })).toThrow(
      /MAIL_BACKEND: must be ses when APP_ENV=production/,
    );
    expect(parseEnv({ ...production, ...sesMail }).MAIL_BACKEND).toBe("ses");
    expect(parseEnv({ ...valid, APP_ENV: "test" }).MAIL_BACKEND).toBe("capture");
  });

  // AC17
  it("requires MAIL_FROM when MAIL_BACKEND=ses, as an email address, without echoing it", () => {
    expect(() => parseEnv({ ...valid, MAIL_BACKEND: "ses" })).toThrow(
      /MAIL_FROM: is required when MAIL_BACKEND=ses/,
    );
    const error = errorOf(() =>
      parseEnv({ ...valid, ...sesMail, MAIL_FROM: "LEAKY-not-an-address" }),
    );
    expect(error.message).toMatch(/MAIL_FROM: must be an email address/);
    expect(error.message).not.toContain("LEAKY");
    expect(parseEnv({ ...valid, ...sesMail }).MAIL_FROM).toBe(sesMail.MAIL_FROM);
    expect(() => parseEnv({ ...valid, MAIL_BACKEND: "smtp" })).toThrow(
      /MAIL_BACKEND: must be one of capture, ses/,
    );
  });
});

describe("Better Auth configuration (ADR-004)", () => {
  // AC1: the secret signs session cookies; a short one is guessable.
  it("requires BETTER_AUTH_SECRET of at least 32 characters, without echoing it", () => {
    expect(() => parseEnv({ DATABASE_URL: valid.DATABASE_URL })).toThrow(
      /BETTER_AUTH_SECRET: is required/,
    );
    const error = errorOf(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "LEAKY-short-secret" }));
    expect(error.message).toMatch(/BETTER_AUTH_SECRET: must be at least 32 characters/);
    expect(error.message).not.toContain("LEAKY");
    expect(parseEnv({ ...valid, BETTER_AUTH_SECRET: "x".repeat(32) }).BETTER_AUTH_SECRET).toBe(
      "x".repeat(32),
    );
  });

  // AC1: production needs the public origin (cookies, trusted origin); elsewhere it is optional.
  it("requires BETTER_AUTH_URL as an http(s) URL in production, and only there", () => {
    const production = {
      ...valid,
      ...sesMail,
      DATABASE_URL: `${valid.DATABASE_URL}?sslmode=verify-full`,
      APP_ENV: "production",
      // The demo: the only production setup that may keep the simulated provider.
      DEMO_MODE: "true",
    };
    expect(() => parseEnv(production)).toThrow(
      /BETTER_AUTH_URL: is required when APP_ENV=production/,
    );
    expect(() => parseEnv({ ...production, BETTER_AUTH_URL: "ftp://hostel.example" })).toThrow(
      /BETTER_AUTH_URL: must be an http\(s\) URL/,
    );
    expect(parseEnv({ ...production, ...productionExtras }).BETTER_AUTH_URL).toBe(
      productionExtras.BETTER_AUTH_URL,
    );
    expect(parseEnv(valid).BETTER_AUTH_URL).toBeUndefined();
    expect(parseEnv({ ...valid, BETTER_AUTH_URL: "http://localhost:3000" }).BETTER_AUTH_URL).toBe(
      "http://localhost:3000",
    );
  });

  // AC3: a code gets 3 attempts (doc 02 §2.8); a limit, so it comes from env.
  it("reads OTP_MAX_ATTEMPTS as a positive integer", () => {
    expect(parseEnv({ ...valid, OTP_MAX_ATTEMPTS: "5" }).OTP_MAX_ATTEMPTS).toBe(5);
    expect(() => parseEnv({ ...valid, OTP_MAX_ATTEMPTS: "0" })).toThrow(/OTP_MAX_ATTEMPTS/);
  });

  // AC4 + AC7: session lifetimes and sign-in limits are limits, so they come from env.
  it("reads the session and sign-in limits as positive integers", () => {
    const env = parseEnv({
      ...valid,
      SESSION_DAYS: "3",
      PRIVILEGED_SESSION_HOURS: "8",
      SIGN_IN_MAX_FAILURES: "4",
      SIGN_IN_WINDOW_MINUTES: "30",
      SIGN_IN_MAX_PER_IP: "50",
      SIGN_UP_MAX_PER_HOUR: "2",
      MFA_MAX_FAILURES: "6",
      MFA_LOCKOUT_MINUTES: "30",
    });
    expect(env).toMatchObject({
      SESSION_DAYS: 3,
      PRIVILEGED_SESSION_HOURS: 8,
      SIGN_IN_MAX_FAILURES: 4,
      SIGN_IN_WINDOW_MINUTES: 30,
      SIGN_IN_MAX_PER_IP: 50,
      SIGN_UP_MAX_PER_HOUR: 2,
      MFA_MAX_FAILURES: 6,
      MFA_LOCKOUT_MINUTES: 30,
    });
    for (const key of [
      "SESSION_DAYS",
      "PRIVILEGED_SESSION_HOURS",
      "SIGN_IN_MAX_FAILURES",
      "SIGN_IN_WINDOW_MINUTES",
      "SIGN_IN_MAX_PER_IP",
      "SIGN_UP_MAX_PER_HOUR",
      "MFA_MAX_FAILURES",
      "MFA_LOCKOUT_MINUTES",
    ]) {
      expect(() => parseEnv({ ...valid, [key]: "0" })).toThrow(new RegExp(key));
    }
  });

  // AC4: the client address behind proxies; 0 is allowed (no proxy after the edge).
  it("reads TRUSTED_PROXY_HOPS as a single digit, 0 allowed", () => {
    expect(parseEnv({ ...valid, TRUSTED_PROXY_HOPS: "0" }).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseEnv({ ...valid, TRUSTED_PROXY_HOPS: "2" }).TRUSTED_PROXY_HOPS).toBe(2);
    for (const bad of ["-1", "10", "1.5", "x"]) {
      expect(() => parseEnv({ ...valid, TRUSTED_PROXY_HOPS: bad })).toThrow(/TRUSTED_PROXY_HOPS/);
    }
  });
});

/**
 * Every environment variable the code reads (AC2): the app schema plus tooling read directly
 * via `process.env` (scripts, drizzle config). Platform- and test-only variables are excluded.
 */
function variablesReadByCode(): Set<string> {
  const NOT_CONFIGURATION = new Set(["NEXT_RUNTIME", "NODE_ENV", "CI"]);
  const files = [
    "drizzle.config.ts",
    ...readdirSync("src", { recursive: true, encoding: "utf8" }).map((f) => join("src", f)),
    ...readdirSync("scripts", { recursive: true, encoding: "utf8" }).map((f) => join("scripts", f)),
  ].filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && !/\.test\.tsx?$/.test(f));
  const found = new Set<string>(envKeys);
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(
      /process\.env(?:\.|\[["'])([A-Z][A-Z0-9_]*)/g,
    )) {
      const name = match[1] ?? "";
      if (!NOT_CONFIGURATION.has(name) && !name.startsWith("TEST_")) found.add(name);
    }
  }
  return found;
}

describe(".env.example", () => {
  const lines = readFileSync(".env.example", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  // AC2
  it("lists exactly the variables the code reads", () => {
    const keys = lines.map((line) => line.split("=")[0]);
    expect([...keys].sort()).toEqual([...variablesReadByCode()].sort());
  });

  // AC2: the scan itself sees tooling variables, not just the app schema.
  it("finds variables read outside the env module", () => {
    expect(variablesReadByCode()).toContain("MIGRATION_DATABASE_URL");
  });

  // AC2
  it("has no values", () => {
    for (const line of lines) {
      expect(line).toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
  });
});
