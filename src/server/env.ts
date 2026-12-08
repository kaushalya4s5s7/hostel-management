import "server-only";
import { z } from "zod";
import { parseReminderOffsets } from "@/lib/reminders";
import { requiresVerifiedTls } from "./db/tls";

/**
 * The one validated configuration module (doc 09 §9.5). Every limit and toggle the code reads
 * comes from here. Each feature adds its variables to the schema and to `.env.example`.
 */
const POSITIVE_INT = "must be a positive integer";
/** Plain decimal digits only: `z.coerce.number` would also accept "0x10", "1e3" and " 5". */
const positiveInt = z
  .string()
  .regex(/^[1-9][0-9]{0,8}$/, { error: POSITIVE_INT })
  .transform(Number);

/** A positive integer within [min, max], from plain decimal digits. */
const boundedInt = (min: number, max: number) =>
  z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/, { error: POSITIVE_INT })
    .transform(Number)
    .refine((value) => value >= min && value <= max, {
      error: `must be between ${min} and ${max}`,
    });

const schema = z
  .object({
    DATABASE_URL: z.url({
      protocol: /^postgres(ql)?$/,
      hostname: /.+/,
      error: "must be a postgres:// URL with a host",
    }),
    // ADR-004: signs session cookies and encrypts Better Auth's own secrets.
    BETTER_AUTH_SECRET: z.string().min(32, { error: "must be at least 32 characters" }),
    // The public origin (cookies, trusted origin for CSRF checks); required in production.
    BETTER_AUTH_URL: z
      .url({ protocol: /^https?$/, hostname: /.+/, error: "must be an http(s) URL" })
      .optional(),
    APP_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DB_POOL_MAX: positiveInt.default(3),
    DB_STATEMENT_TIMEOUT_MS: positiveInt.default(10_000),
    PAGE_SIZE: positiveInt.default(20),
    MAX_PAGE_SIZE: positiveInt.default(100),
    // properties-and-inventory: most beds a room (and a room type's capacity) may have.
    MAX_BEDS_PER_ROOM: positiveInt.default(20),
    // ADR-021: `capture` keeps mail in the database for /dev/mailbox; `ses` sends it.
    MAIL_BACKEND: z.enum(["capture", "ses"]).default("capture"),
    MAIL_FROM: z.email({ error: "must be an email address" }).optional(),
    // Doc 02 §2.8: a verification or reset code expires after 10 minutes, an invitation after 7 days.
    OTP_VALID_MINUTES: positiveInt.default(10),
    INVITATION_VALID_DAYS: positiveInt.default(7),
    // Doc 02 §2.8: a verification or reset code allows 3 attempts, then it is invalid.
    OTP_MAX_ATTEMPTS: positiveInt.default(3),
    // Doc 02 §2.8: sessions slide to 7 days; owner/admin/platform sessions end 12 h after sign-in.
    SESSION_DAYS: positiveInt.default(7),
    PRIVILEGED_SESSION_HOURS: positiveInt.default(12),
    // Doc 02 §2.8: 5 failed sign-ins per account + IP in 15 minutes, then 429.
    SIGN_IN_MAX_FAILURES: positiveInt.default(5),
    SIGN_IN_WINDOW_MINUTES: positiveInt.default(15),
    // Sign-in requests per client IP in the same window, any account (spraying; WAF is the flood guard).
    SIGN_IN_MAX_PER_IP: positiveInt.default(30),
    // [added] Owner sign-ups per client IP per hour (`signUpOwner` → RATE_LIMITED).
    SIGN_UP_MAX_PER_HOUR: positiveInt.default(20),
    // AC6 (NIST SP 800-63B): wrong TOTP/backup codes in a row before the second step locks, and for how long.
    MFA_MAX_FAILURES: positiveInt.default(10),
    MFA_LOCKOUT_MINUTES: positiveInt.default(15),
    // Proxies after the edge that append to x-forwarded-for; 0 = the last address is the client.
    TRUSTED_PROXY_HOPS: z
      .string()
      .regex(/^[0-9]$/, { error: "must be a digit 0-9" })
      .transform(Number)
      .default(0),
    // Invitation acceptance attempts per client address and window (stored in the database).
    INVITE_ACCEPT_MAX_ATTEMPTS: positiveInt.default(10),
    INVITE_ACCEPT_WINDOW_MINUTES: positiveInt.default(15),
    // subscriptions-and-support (F17): trial length, grace after a trial or period ends, and the
    // longest a support access grant may last.
    TRIAL_DAYS: positiveInt.default(14),
    GRACE_DAYS: positiveInt.default(7),
    SUPPORT_ACCESS_MAX_HOURS: positiveInt.default(72),
    // --- track A (residents): private file storage (ADR-011) ---
    // `local` keeps files under .storage/ (development and test); production needs `s3`.
    STORAGE_BACKEND: z.enum(["local", "s3"]).default("local"),
    S3_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { error: "must be an S3 bucket name" })
      .optional(),
    AWS_REGION: z
      .string()
      .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, { error: "must be an AWS region like ap-south-1" })
      .default("ap-south-1"),
    // Largest accepted upload (5 MB: below the 6 MB platform limit, doc 02).
    MAX_UPLOAD_BYTES: positiveInt.default(5_242_880),
    // --- end track A ---
    // feature 8 (maintenance): photos per ticket, and how long after resolve/close a ticket can
    // be reopened.
    TICKET_MAX_PHOTOS: positiveInt.default(3),
    TICKET_REOPEN_DAYS: positiveInt.default(7),
    // communications: most recipients of one announcement (above the 17,000-resident largest
    // organisation, doc 02 §2.7) and new announcements per organisation per rolling 24 hours.
    ANNOUNCEMENT_MAX_RECIPIENTS: positiveInt.default(20000),
    ANNOUNCEMENTS_PER_DAY: positiveInt.default(20),
    // communications: emails sent per send request (about 3 s at the pacing below), the pacing of
    // delivery-log email (doc 02 §2.7) and the attempts before a delivery is given up (doc 05 §5.6).
    ANNOUNCEMENT_EMAIL_BATCH: positiveInt.default(30),
    MAIL_MAX_PER_SECOND: positiveInt.default(10),
    MAIL_MAX_ATTEMPTS: positiveInt.default(5),
    // subscriptions part 2: the organisation export runs in the request (TD100): the most rows
    // it will write, the seconds it may take (below the 60 s platform limit), requests per
    // organisation per 24 h, and how long a finished archive stays downloadable.
    ORG_EXPORT_MAX_ROWS: positiveInt.default(500_000),
    ORG_EXPORT_BUDGET_SECONDS: positiveInt
      .refine((value) => value >= 5 && value <= 50, { error: "must be between 5 and 50" })
      .default(40),
    ORG_EXPORT_MAX_PER_DAY: positiveInt.default(5),
    ORG_EXPORT_KEEP_DAYS: positiveInt.default(7),
    // subscriptions part 2: days between closing an account and its data being purged; the
    // owner can reopen until then.
    CLOSURE_RETENTION_DAYS: positiveInt
      .refine((value) => value >= 7 && value <= 365, { error: "must be between 7 and 365" })
      .default(30),
    // ADR-017/021: "Try the demo as …" on /sign-in and /api/auth/demo/sign-in (404 when false).
    DEMO_MODE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    // release: days a retired demo organisation is kept before the nightly reset purges it.
    DEMO_RETIRED_KEEP_DAYS: positiveInt
      .refine((value) => value >= 1 && value <= 90, { error: "must be between 1 and 90" })
      .default(7),
    // billing
    // ADR-023: the bearer secret of POST /api/jobs/run (the scheduler's call); unset = route 404.
    JOB_RUNNER_SECRET: z.string().min(32, { error: "must be at least 32 characters" }).optional(),
    // Longest one runner call works, and longest the in-request kick works (seconds).
    JOB_BATCH_SECONDS: boundedInt(5, 50).default(40),
    JOB_KICK_SECONDS: boundedInt(1, 20).default(10),
    // Attempts before a failing job is `dead`.
    JOB_MAX_ATTEMPTS: boundedInt(1, 20).default(5),
    // Residents per billing transaction (doc 02 §2.4: a chunk of 500 takes about 1.5 s).
    BILLING_CHUNK_SIZE: boundedInt(1, 2000).default(500),
    // Doc 02 §2.10 (A6): an adjustment or void at or above this (paise, ₹25,000) needs a second
    // approver. 0 sends every correction to approval.
    APPROVAL_THRESHOLD_PAISE: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,11})$/, { error: "must be a whole number of paise, 0 or more" })
      .transform(Number)
      .default(2_500_000),
    // payments-and-ledger (ADR-009, ADR-025)
    PAYMENT_PROVIDER: z.enum(["simulated", "razorpay"]).default("simulated"),
    // HMAC secret of the provider webhooks (and of the simulated checkout's own events).
    PAYMENT_WEBHOOK_SECRET: z
      .string()
      .regex(/^\S{32,}$/, { error: "must be at least 32 characters, without spaces" })
      .optional(),
    // Razorpay test mode only: the key id must start with rzp_test_.
    // A field rule, so it is reported even when another variable is invalid too.
    RAZORPAY_KEY_ID: z
      .string()
      .regex(/^rzp_test_[A-Za-z0-9]+$/, {
        error: "must be a test key (rzp_test_…): live payments are not enabled",
      })
      .optional(),
    RAZORPAY_KEY_SECRET: z
      .string()
      .regex(/^\S+$/, { error: "must be the key secret, without spaces" })
      .optional(),
    ONLINE_PAYMENT_EXPIRY_MINUTES: boundedInt(15, 1440).default(30),
    PAYMENT_CLAIMS_MAX_PENDING: boundedInt(1, 20).default(3),
    SETTLEMENT_EXPECTED_DAYS: boundedInt(1, 30).default(3),
    // communications part 2
    // Deliveries one email dispatch job claims and sends per run (about 3 s at 10 a second).
    MAIL_DISPATCH_BATCH: positiveInt.default(30),
    // Reminder stages: days relative to the due date (1 to 5 distinct integers in -30..30).
    DUES_REMINDER_OFFSETS: z
      .string()
      .refine((value) => parseReminderOffsets(value) !== null, {
        error: "must be 1 to 5 distinct whole days between -30 and 30, like -3,0,3",
      })
      .transform((value) => parseReminderOffsets(value)!)
      .default([-3, 0, 3]),
    // The UTC hour from which the daily reminder job is created (4 = 09:30 in India).
    DUES_REMINDER_HOUR_UTC: z
      .string()
      .regex(/^(0|[1-9][0-9]?)$/, { error: "must be a whole hour from 0 to 23" })
      .transform(Number)
      .refine((value) => value <= 23, { error: "must be a whole hour from 0 to 23" })
      .default(4),
    // How many days late a missed stage may still be sent.
    DUES_REMINDER_CATCH_UP_DAYS: z
      .string()
      .regex(/^(0|[1-9][0-9]?)$/, { error: "must be a whole number of days from 0 to 30" })
      .transform(Number)
      .refine((value) => value <= 30, { error: "must be a whole number of days from 0 to 30" })
      .default(2),
    // Invoices per reminder sweep transaction.
    DUES_REMINDER_CHUNK: boundedInt(1, 5000).default(500),
    // How far ahead an announcement may be scheduled (days).
    ANNOUNCEMENT_SCHEDULE_MAX_DAYS: boundedInt(1, 365).default(30),
    // SES events (ADR-027): the configuration set delivery-log mail is sent with, and the one SNS
    // topic `/api/mail/events` accepts (unset: the route is 404).
    SES_CONFIGURATION_SET: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, { error: "must be an SES configuration set name" })
      .optional(),
    SES_EVENTS_TOPIC_ARN: z
      .string()
      .regex(/^arn:aws:sns:[a-z0-9-]+:[0-9]{12}:[A-Za-z0-9_-]{1,256}$/, {
        error: "must be an SNS topic ARN",
      })
      .optional(),
    // dashboard-and-reports
    // Days ahead the arrivals metric looks, today included (A131); 1 to 31.
    DASHBOARD_WINDOW_DAYS: boundedInt(1, 31).default(7),
    // Most rows in one report export (doc 02 §2.9), and in a PDF one (A137); days a ready export
    // can be downloaded (A136).
    EXPORT_MAX_ROWS: positiveInt.default(250_000),
    EXPORT_PDF_MAX_ROWS: boundedInt(1, 10_000).default(2000),
    EXPORT_KEEP_DAYS: boundedInt(1, 30).default(7),
    // bulk-import: most data rows of one file, largest upload (5 MB, below the platform limit),
    // largest an .xlsx may uncompress to (a zip bomb is refused before parsing) and rows staged,
    // validated or committed per transaction.
    IMPORT_MAX_ROWS: boundedInt(1, 100_000).default(25_000),
    IMPORT_MAX_BYTES: boundedInt(1_024, 52_428_800).default(5_242_880),
    IMPORT_MAX_UNCOMPRESSED_BYTES: boundedInt(1_024, 524_288_000).default(52_428_800),
    IMPORT_CHUNK_ROWS: boundedInt(1, 5000).default(1000),
  })
  .refine((env) => env.PAGE_SIZE <= env.MAX_PAGE_SIZE, {
    path: ["PAGE_SIZE"],
    error: "must not exceed MAX_PAGE_SIZE",
  })
  // AC18: production reaches RDS over the internet (TD1), so the server must be verified.
  .refine((env) => env.APP_ENV !== "production" || requiresVerifiedTls(env.DATABASE_URL), {
    path: ["DATABASE_URL"],
    error: "must use sslmode=verify-full when APP_ENV=production",
  })
  // AC17: production delivers real mail; captured mail is for development and test only.
  .refine((env) => env.APP_ENV !== "production" || env.MAIL_BACKEND === "ses", {
    path: ["MAIL_BACKEND"],
    error: "must be ses when APP_ENV=production",
  })
  .refine((env) => env.APP_ENV !== "production" || env.BETTER_AUTH_URL !== undefined, {
    path: ["BETTER_AUTH_URL"],
    error: "is required when APP_ENV=production",
  })
  // --- track A (residents): AC9 ---
  .refine((env) => env.APP_ENV !== "production" || env.STORAGE_BACKEND === "s3", {
    path: ["STORAGE_BACKEND"],
    error: "must be s3 when APP_ENV=production",
  })
  .refine((env) => env.STORAGE_BACKEND !== "s3" || env.S3_BUCKET !== undefined, {
    path: ["S3_BUCKET"],
    error: "is required when STORAGE_BACKEND=s3",
  })
  // --- end track A ---
  .refine((env) => env.MAIL_BACKEND !== "ses" || env.MAIL_FROM !== undefined, {
    path: ["MAIL_FROM"],
    error: "is required when MAIL_BACKEND=ses",
  })
  // billing: production needs the secret the scheduler sends (ADR-023).
  .refine((env) => env.APP_ENV !== "production" || env.JOB_RUNNER_SECRET !== undefined, {
    path: ["JOB_RUNNER_SECRET"],
    error: "is required when APP_ENV=production",
  })
  // payments: the webhook secret is required in production whatever the provider (AC17); the
  // Razorpay keys when it is selected, and only test keys are accepted (live is TD9).
  .refine((env) => env.APP_ENV !== "production" || env.PAYMENT_WEBHOOK_SECRET !== undefined, {
    path: ["PAYMENT_WEBHOOK_SECRET"],
    error: "is required when APP_ENV=production",
  })
  // review-round-1 AC1 (TD173): the simulated provider lets a resident complete their own payment
  // without money moving. That is the demo's purpose (ADR-009, ADR-017) and nowhere else's.
  .refine(
    (env) => env.APP_ENV !== "production" || env.PAYMENT_PROVIDER === "razorpay" || env.DEMO_MODE,
    {
      path: ["PAYMENT_PROVIDER"],
      error: "must be razorpay when APP_ENV=production, unless DEMO_MODE=true",
    },
  )
  .refine(
    (env) => env.PAYMENT_PROVIDER !== "razorpay" || env.PAYMENT_WEBHOOK_SECRET !== undefined,
    {
      path: ["PAYMENT_WEBHOOK_SECRET"],
      error: "is required when PAYMENT_PROVIDER=razorpay",
    },
  )
  .refine((env) => env.PAYMENT_PROVIDER !== "razorpay" || env.RAZORPAY_KEY_ID !== undefined, {
    path: ["RAZORPAY_KEY_ID"],
    error: "is required when PAYMENT_PROVIDER=razorpay",
  })
  .refine((env) => env.PAYMENT_PROVIDER !== "razorpay" || env.RAZORPAY_KEY_SECRET !== undefined, {
    path: ["RAZORPAY_KEY_SECRET"],
    error: "is required when PAYMENT_PROVIDER=razorpay",
  });

export type Env = z.infer<typeof schema>;

/** The variable names the schema declares; `.env.example` must list exactly these (AC2). */
export const envKeys: readonly string[] = Object.keys(schema.shape);

export class EnvError extends Error {
  override name = "EnvError";
}

/**
 * Parse a variable source. Empty strings count as unset, so a copied `.env.example` fails on
 * the required variables instead of passing blanks. Messages name the variable and the rule,
 * never the value (AC1): a malformed URL may carry a password.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const present = Object.fromEntries(
    envKeys.flatMap((key) => {
      const value = source[key];
      return value === undefined || value === "" ? [] : [[key, value]];
    }),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const key = issue.path.join(".") || "(root)";
    const missing = issue.code === "invalid_type" && !(key in present);
    const rule = missing ? "is required" : ruleOf(issue);
    return `  ${key}: ${rule}`;
  });
  throw new EnvError(`Invalid environment configuration:\n${problems.join("\n")}`);
}

/**
 * The rule a present value broke. Every format and refine rule in the schema carries a fixed
 * `error` string, so messages used verbatim never echo the input (a test loops every key).
 */
function ruleOf(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "invalid_value":
      return `must be one of ${issue.values.map(String).join(", ")}`;
    case "invalid_type":
      return POSITIVE_INT;
    case "invalid_format":
    case "too_small":
    case "custom":
      return issue.message;
    default:
      return "is invalid";
  }
}

let cached: Env | undefined;

/** The process configuration, validated once on first use. */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
