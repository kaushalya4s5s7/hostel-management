import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";
import { emailOTP } from "better-auth/plugins";
import { db, type Database } from "../db/client";
import * as schema from "../db/schema";
import { env, type Env } from "../env";
import { logger } from "../logger";
import { resetCodeMail, sendMail, verificationCodeMail, type MailMessage } from "../mail";
import { normalizeEmail } from "./email";
import { checkPassword } from "./password";
import { userHasMfa } from "./mfa";

/**
 * Better Auth (ADR-004, ADR-021): email + password, sessions in Postgres, email codes for
 * verification and reset only (never as a sign-in factor), rate limits in the database.
 *
 * What it does **not** do: create accounts. Owners are created by `signUpOwner` together with
 * their organisation in one transaction, and staff by accepting an invitation (ticket 07), so
 * the library's own sign-up and code sign-in endpoints are switched off.
 */

/** The two purposes a code is ever sent for. */
export type CodePurpose = "email-verification" | "forget-password";
export type SendCode = (message: {
  email: string;
  code: string;
  purpose: CodePurpose;
}) => Promise<void>;

export type AuthConfig = Pick<
  Env,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "APP_ENV" | "OTP_VALID_MINUTES" | "OTP_MAX_ATTEMPTS"
>;

export interface AuthDependencies {
  database: Database;
  config: AuthConfig;
  sendCode: SendCode;
}

/** Upper bound the library checks before hashing; the policy's own maximum (128) is stricter. */
const HASH_INPUT_MAX = 512;

/**
 * Endpoints this product does not offer (see above); they answer 404. The library matches
 * these against the literal request path, so a route with a parameter (`/reset-password/:token`)
 * is also refused by the hook below, which sees the route pattern.
 */
export const DISABLED_PATHS: readonly string[] = [
  "/sign-up/email",
  "/sign-in/email-otp",
  // Link-based verification and reset: codes are used instead.
  "/send-verification-email",
  "/verify-email",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  // Changing the email needs its own flow (demo accounts may not change it, ADR-021).
  "/change-email",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
];

/**
 * Where a signed-in user's new password arrives, and in which body field: the policy runs
 * before each. Reset by code has its own order (`checkResetPassword`). The library's
 * `setPassword` is server-only (no HTTP route) and nothing here calls it.
 */
const PASSWORD_FIELDS: Record<string, "newPassword"> = {
  "/change-password": "newPassword",
  "/set-password": "newPassword",
};

const RESET_PATH = "/email-otp/reset-password";
/** What the library answers for a wrong, expired or used-up code; see `checkResetPassword`. */
const CODE_FAILURES: readonly string[] = ["INVALID_OTP", "OTP_EXPIRED", "TOO_MANY_ATTEMPTS"];

const ALLOWED_CODE_TYPES: readonly string[] = ["email-verification", "forget-password"];

function weakPassword(message: string): APIError {
  return new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message });
}

/** The one answer to a reset code that doesn't work, for any email (AC5). */
function codeRefused(): APIError {
  return new APIError("BAD_REQUEST", {
    code: "INVALID_OTP",
    message: "This code is wrong or has expired. Request a new one.",
  });
}

function errorCode(error: unknown): string | undefined {
  return error instanceof APIError ? (error.body?.code as string | undefined) : undefined;
}

export function createAuth({ database, config, sendCode }: AuthDependencies) {
  /** Set once the instance exists: the reset check calls the library's own code check. */
  const library: { checkCode?: (body: { email: string; otp: string }) => Promise<unknown> } = {};

  /**
   * The policy for a reset by code, in an order that never reveals whether the account exists
   * (AC5): the minimum depends on the account (15, or 8 with MFA), so it may only be applied
   * once the code has proved the caller holds the mailbox.
   *
   * 1. Rules that hold for every account (8+ characters, at most 128, no control characters,
   *    not common): the answer is the same whoever the email belongs to.
   * 2. The code, by the library's own check: one attempt counted per wrong guess, a correct
   *    code left unused for the reset itself. A wrong, expired or used-up code gets one answer,
   *    since an expired or exhausted code exists only for a real account.
   * 3. The account's own minimum. A refusal here leaves the code usable for another try.
   */
  async function checkResetPassword(body: Record<string, unknown>): Promise<void> {
    const { password, otp } = body;
    if (typeof password !== "string" || typeof otp !== "string" || typeof body.email !== "string") {
      return; // the endpoint's own schema rejects it
    }
    const general = checkPassword(password, true);
    if (!general.ok) throw weakPassword(general.message);

    const email = normalizeEmail(body.email);
    const { checkCode } = library;
    if (!checkCode) throw new Error("auth: reset policy used before the instance exists");
    try {
      await checkCode({ email, otp });
    } catch (error) {
      if (CODE_FAILURES.includes(errorCode(error) ?? "")) throw codeRefused();
      throw error;
    }

    const userId = await userIdByEmail(database, email);
    const own = checkPassword(password, userId ? await userHasMfa(database, userId) : false);
    if (!own.ok) throw weakPassword(own.message);
  }

  const policy = createAuthMiddleware(async (ctx) => {
    // A route with a parameter can't be listed in `disabledPaths` (see DISABLED_PATHS).
    if (DISABLED_PATHS.includes(ctx.path)) throw new APIError("NOT_FOUND");

    const body = ctx.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== "object") return;

    // The OTP endpoint would send codes for sign-in or an email change too.
    if (
      ctx.path === "/email-otp/send-verification-otp" &&
      !ALLOWED_CODE_TYPES.includes(String(body.type))
    ) {
      throw new APIError("BAD_REQUEST", {
        code: "VALIDATION_FAILED",
        message: "Unknown code type.",
      });
    }

    if (ctx.path === RESET_PATH) await checkResetPassword(body);

    const field = PASSWORD_FIELDS[ctx.path];
    if (field) {
      const password = body[field];
      if (typeof password !== "string") return; // the endpoint's own schema rejects it
      const userId = (await getSessionFromCtx(ctx))?.user.id;
      const result = checkPassword(password, userId ? await userHasMfa(database, userId) : false);
      if (!result.ok) throw weakPassword(result.message);
    }

    // Emails are trimmed and lower-case everywhere (spec edge case).
    if (typeof body.email === "string") {
      return { context: { body: { ...body, email: normalizeEmail(body.email) } } };
    }
  });

  const instance = betterAuth({
    appName: "Hostel Management",
    secret: config.BETTER_AUTH_SECRET,
    ...(config.BETTER_AUTH_URL ? { baseURL: config.BETTER_AUTH_URL } : {}),
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: 8,
      maxPasswordLength: HASH_INPUT_MAX,
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      // An unverified user who tries to sign in gets a fresh code instead of a session.
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    session: {
      // No cookie cache: a deleted session row ends access on the very next request (F14.2).
      cookieCache: { enabled: false },
      additionalFields: {
        // The role this session acts in (identity-and-access-04); set by the server only.
        activeMembershipId: { type: "string", required: false, input: false },
      },
    },
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      // Native joins: the per-request session lookup is one query, session ⋈ user (getCtx).
      database: { joins: true },
      useSecureCookies: config.APP_ENV === "production",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    },
    disabledPaths: [...DISABLED_PATHS],
    hooks: { before: policy },
    telemetry: { enabled: false },
    logger: {
      level: "warn",
      // The library's message only: its extra arguments can carry request data.
      log: (level, message) => {
        const method = level === "error" ? "error" : level === "warn" ? "warn" : "info";
        logger()[method]({ reason: "auth.library" }, message);
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: config.OTP_VALID_MINUTES * 60,
        allowedAttempts: config.OTP_MAX_ATTEMPTS,
        storeOTP: "hashed",
        disableSignUp: true,
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "email-verification" || type === "forget-password") {
            await sendCode({ email, code: otp, purpose: type });
          }
        },
      }),
      // Must stay last: it copies Set-Cookie from auth calls made in server actions.
      nextCookies(),
    ],
  });
  library.checkCode = ({ email, otp }) =>
    instance.api.checkVerificationOTP({ body: { email, otp, type: "forget-password" } });
  return instance;
}

export type Auth = ReturnType<typeof createAuth>;

async function userIdByEmail(database: Database, email: string): Promise<string | undefined> {
  const [row] = await database
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);
  return row?.id;
}

/**
 * Sends a code by email with the template for its purpose; never throws (`sendMail` logs
 * `mail.send_failed`), so a mail outage can't fail the sign-up that triggered it.
 */
export function createCodeSender(
  send: (message: MailMessage) => Promise<boolean>,
  validMinutes: number,
): SendCode {
  return async ({ email, code, purpose }) => {
    const content =
      purpose === "email-verification"
        ? verificationCodeMail({ code, validMinutes })
        : resetCodeMail({ code, validMinutes });
    await send({ ...content, to: email });
  };
}

const globalForAuth = globalThis as unknown as { hostelAuth?: Auth };

/** The process's Better Auth instance, on the shared pool and the configured mailer. */
export function auth(): Auth {
  if (!globalForAuth.hostelAuth) {
    const config = env();
    globalForAuth.hostelAuth = createAuth({
      database: db(),
      config,
      sendCode: createCodeSender(sendMail, config.OTP_VALID_MINUTES),
    });
  }
  return globalForAuth.hostelAuth;
}
