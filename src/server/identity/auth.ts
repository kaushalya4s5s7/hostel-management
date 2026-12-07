import "server-only";
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getIP,
  getSessionFromCtx,
  isAPIError,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";
import { after } from "next/server";
import { eq } from "drizzle-orm";
import { emailOTP, twoFactor } from "better-auth/plugins";
import { z } from "zod";
import { CLIENT_IP_HEADER } from "@/lib/client-ip";
import { ORG_ROLES } from "@/lib/roles";
import { sanitizeErrorMessage } from "@/lib/redact";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import * as schema from "../db/schema";
import { env, type Env } from "../env";
import { logger, requestLogger, type Logger } from "../logger";
import { resetCodeMail, sendMail, verificationCodeMail, type MailMessage } from "../mail";
import { normalizeEmail } from "./email";
import { checkPassword } from "./password";
import { mfaStatus, recordMfaChange, userHasMfa } from "./mfa";
import { TOTP_ISSUER } from "./totp-setup";
import { isPrivilegedUser } from "./privileged";
import { DEMO_SITE, findDemoAccount, isDemoAccount, isDemoEmail, type DemoSite } from "./demo";
import { clearThrottle, hitThrottle, pruneThrottles, throttleKey } from "./throttle";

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
  | "BETTER_AUTH_SECRET"
  | "BETTER_AUTH_URL"
  | "APP_ENV"
  | "OTP_VALID_MINUTES"
  | "OTP_MAX_ATTEMPTS"
  | "SESSION_DAYS"
  | "PRIVILEGED_SESSION_HOURS"
  | "SIGN_IN_MAX_FAILURES"
  | "SIGN_IN_WINDOW_MINUTES"
  | "SIGN_IN_MAX_PER_IP"
  | "MFA_MAX_FAILURES"
  | "MFA_LOCKOUT_MINUTES"
> &
  // Optional so existing callers keep the default: the demo sign-in is off (404).
  Partial<Pick<Env, "DEMO_MODE">>;

export interface AuthDependencies {
  database: Database;
  config: AuthConfig;
  sendCode: SendCode;
  /** "Now" for the session cap and the throttles (ADR-018); tests fake `Date` instead. */
  clock?: Clock;
  /** Parent of the per-request logger; defaults to the process logger. */
  logger?: Logger;
  /** Runs a task after the response; defaults to `afterResponse`. */
  runInBackground?: (task: Promise<unknown>) => void;
  /** The demo organisation the one-click sign-in opens; tests use their own. */
  demoSite?: DemoSite;
}

/**
 * Keeps `task` running after the response is sent: Next's `after()` inside a request, so the
 * runtime waits for it; outside one (scripts, tests) the task simply runs on. The caller
 * handles the task's errors.
 */
export function afterResponse(task: Promise<unknown>): void {
  try {
    after(task);
  } catch {
    // Outside a request scope: nothing to extend, the promise is already running.
  }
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
  // Deprecated duplicate of /email-otp/request-password-reset.
  "/forget-password/email-otp",
  // Its raw OTP_EXPIRED / TOO_MANY_ATTEMPTS exist only for real accounts (an account oracle).
  // The reset policy still calls it server-side (`checkResetPassword`); see the hook.
  "/email-otp/check-verification-otp",
  // Two-step sign-in is TOTP or a backup code only: an emailed code is never a second factor
  // (ADR-004, NIST SP 800-63B-4).
  "/two-factor/send-otp",
  "/two-factor/verify-otp",
  // The key is shown once, at enrolment; it can't be fetched again later.
  "/two-factor/get-totp-uri",
  // Backup codes are issued once with the enrolment (spec AC6); no regeneration in Phase 1.
  "/two-factor/generate-backup-codes",
];

const CHECK_CODE_PATH = "/email-otp/check-verification-otp";
const VERIFY_EMAIL_PATH = "/email-otp/verify-email";
/** The part of the library's endpoint context the session cap needs. */
type AuthContextLike = { internalAdapter: { deleteSession: (token: string) => Promise<unknown> } };

const SIGN_IN_PATH = "/sign-in/email";
const GET_SESSION_PATH = "/get-session";
const DAY_SECONDS = 24 * 60 * 60;
/** Counters older than this are certainly outside every window; pruned after a sign-in. */
const THROTTLE_RETENTION_MS = DAY_SECONDS * 1000;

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

/** "Try the demo as …" (AC18): a session for a seeded demo account, only when DEMO_MODE=true. */
export const DEMO_SIGN_IN_PATH = "/demo/sign-in";

/**
 * What a demo account may not do (ADR-021, KD9): everyone who clicks "Try the demo as …" shares
 * the account, so these would change what the next visitor gets, or show and end their
 * sessions: the password, enrolling two-step sign-in (it would lock the others out), the
 * profile, and the session list and its "sign out everywhere". Answered FORBIDDEN. Changing
 * the email isn't offered to anyone (DISABLED_PATHS). A reset code is never sent to a demo
 * account (`sendVerificationOTP` below).
 */
export const DEMO_REFUSED_PATHS: readonly string[] = [
  "/change-password",
  "/set-password",
  "/two-factor/enable",
  "/update-user",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/unlink-account",
  "/delete-user",
];

const VERIFY_TOTP_PATH = "/two-factor/verify-totp";
const VERIFY_BACKUP_CODE_PATH = "/two-factor/verify-backup-code";
const DISABLE_MFA_PATH = "/two-factor/disable";
/** The plugin's cookie naming the pending sign-in challenge (signed; value = challenge id). */
const TWO_FACTOR_COOKIE = "two_factor";
/** TOTP time step; the library also accepts the step before and after (window 1). */
const TOTP_PERIOD_SECONDS = 30;
/** How long a used TOTP stays refused: the whole time the library would still accept it. */
const TOTP_REPLAY_SECONDS = 3 * TOTP_PERIOD_SECONDS;

/**
 * What the `before` hook learnt about a second-factor request, for the `after` hook: whose
 * code it is, whether it is a sign-in (challenge cookie) or a signed-in user's check, whether
 * it confirms an enrolment, and the replay claim to give back if the code turns out wrong.
 * Keyed by the request's auth context object, which both hooks share.
 */
interface SecondFactorRequest {
  userId: string;
  signIn: boolean;
  enrolling: boolean;
  claim?: string;
}
const secondFactorRequests = new WeakMap<object, SecondFactorRequest>();

function weakPassword(message: string): APIError {
  return new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message });
}

/** The one answer to a reset or verification code that doesn't work, for any email (AC5). */
function codeRefused(): APIError {
  return new APIError("BAD_REQUEST", {
    code: "INVALID_OTP",
    message: "This code is wrong or has expired. Request a new one.",
  });
}

function errorCode(error: unknown): string | undefined {
  return error instanceof APIError ? (error.body?.code as string | undefined) : undefined;
}

export function createAuth({
  database,
  config,
  sendCode,
  clock = systemClock,
  logger: parentLogger,
  runInBackground = afterResponse,
  demoSite = DEMO_SITE,
}: AuthDependencies) {
  const log = () => requestLogger(parentLogger);
  const signInRule = {
    max: config.SIGN_IN_MAX_FAILURES,
    windowSeconds: config.SIGN_IN_WINDOW_MINUTES * 60,
  };
  const clientIp = (ctx: { request?: Request; headers?: Headers }) => {
    const source = ctx.request ?? ctx.headers;
    return source ? getIP(source, options) : null;
  };
  /** Failed sign-ins are counted per account + client address (doc 02 §2.8). */
  const signInKey = (ctx: { request?: Request; headers?: Headers }, email: string) =>
    throttleKey("sign-in", normalizeEmail(email), clientIp(ctx));

  /** Set once the instance exists: the reset check calls the library's own code check. */
  const library: {
    checkCode?: (body: { email: string; otp: string; type: CodePurpose }) => Promise<unknown>;
  } = {};

  /**
   * Email verification by code gets the same treatment as reset (ticket 02 review N1): the
   * code is checked first by the library's own check (a wrong guess counts one attempt, a
   * correct code stays unused for the endpoint), and every refusal is the one `codeRefused()`
   * answer, since an expired or used-up code exists only for a real account.
   */
  async function checkVerificationCode(body: Record<string, unknown>): Promise<void> {
    const { otp, email } = body;
    if (typeof otp !== "string" || typeof email !== "string") return; // the schema rejects it
    const { checkCode } = library;
    if (!checkCode) throw new Error("auth: code check used before the instance exists");
    try {
      await checkCode({ email: normalizeEmail(email), otp, type: "email-verification" });
    } catch (error) {
      if ([...CODE_FAILURES, "USER_NOT_FOUND"].includes(errorCode(error) ?? "")) {
        throw codeRefused();
      }
      throw error;
    }
  }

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
      await checkCode({ email, otp, type: "forget-password" });
    } catch (error) {
      if (CODE_FAILURES.includes(errorCode(error) ?? "")) throw codeRefused();
      throw error;
    }

    const userId = await userIdByEmail(database, email);
    const own = checkPassword(password, userId ? await userHasMfa(database, userId) : false);
    if (!own.ok) throw weakPassword(own.message);
  }

  /**
   * Whose second factor a verify request checks: the signed-in user's (enrolment confirmation,
   * or a check by a user who already has a session), or, during sign-in, the user named by the
   * signed challenge cookie the password step set. Null when neither: the endpoint refuses it.
   */
  async function secondFactorRequest(
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
  ): Promise<SecondFactorRequest | null> {
    const current = ctx.headers?.get("cookie")?.includes("session_token")
      ? await getSessionFromCtx(ctx)
      : null;
    if (current) {
      const enabled = (current.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled;
      return {
        userId: current.user.id,
        signIn: false,
        enrolling: ctx.path === VERIFY_TOTP_PATH && enabled !== true,
      };
    }
    const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
    const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    if (!challenge) return null;
    const record = await ctx.context.internalAdapter.findVerificationValue(challenge);
    if (!record || !(new Date(record.expiresAt).getTime() > Date.now())) return null;
    return { userId: record.value, signIn: true, enrolling: false };
  }

  /**
   * A TOTP is accepted once (NIST SP 800-63B §5.1.4.2): the code is claimed for its user in
   * `auth_throttles` before the library checks it, atomically, so a code already used (or in
   * use by a concurrent request) is refused like a wrong one. The `after` hook gives the claim
   * back when the code was wrong, so a typo never blocks the right code.
   */
  async function claimTotp(request: SecondFactorRequest, code: string): Promise<void> {
    const key = throttleKey("totp-used", request.userId, code);
    const claimed = await hitThrottle(
      database,
      key,
      { max: 1, windowSeconds: TOTP_REPLAY_SECONDS },
      clock.now(),
    );
    if (!claimed.allowed) {
      (await log()).warn({ reason: "auth.mfa_failed", code: "TOTP_REUSED" }, "TOTP reused");
      throw new APIError("UNAUTHORIZED", { code: "INVALID_CODE", message: "Invalid code" });
    }
    request.claim = key;
  }

  /**
   * Turning TOTP off (AC6): refused with MFA_REQUIRED while the user's roles require it (owner
   * or admin outside the demo, platform role), whichever organisation they came from; and
   * refused when it isn't on, so `mfa.disabled` is only ever audited for a real change. The
   * library then checks the password (re-authentication).
   */
  async function checkDisableMfa(
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
  ): Promise<void> {
    const current = await getSessionFromCtx(ctx);
    if (!current) return; // the endpoint answers 401
    const status = await mfaStatus(database, current.user.id);
    if (status.required) {
      (await log()).info(
        { reason: "auth.mfa_required", userId: current.user.id, scope: "disable" },
        "two-step sign-in can't be turned off",
      );
      throw new APIError("FORBIDDEN", {
        code: "MFA_REQUIRED",
        message: "Your role requires two-step sign-in, so it can't be turned off.",
      });
    }
    if (!status.enabled) {
      throw new APIError("BAD_REQUEST", {
        code: "TWO_FACTOR_NOT_ENABLED",
        message: "Two-step sign-in isn't on.",
      });
    }
    secondFactorRequests.set(ctx.context, {
      userId: current.user.id,
      signIn: false,
      enrolling: false,
    });
  }

  /** Whether a session is past its privileged cap (Clock), in which case it is deleted. */
  const pastCap = (session: { absoluteExpiresAt?: unknown } | undefined) => {
    const cap = session?.absoluteExpiresAt;
    if (!cap) return false;
    const end = new Date(cap as string | Date).getTime();
    return !(end > clock.now().getTime());
  };
  const endIfPastCap = async (
    ctx: { context: AuthContextLike },
    current: { session: { token: string; absoluteExpiresAt?: unknown } } | null,
  ): Promise<boolean> => {
    if (!current || !pastCap(current.session)) return false;
    await ctx.context.internalAdapter.deleteSession(current.session.token);
    (await log()).info({ reason: "auth.session_expired", scope: "privileged" }, "session ended");
    return true;
  };

  /**
   * Refuses DEMO_REFUSED_PATHS for a signed-in demo account. One extra query, and only on those
   * endpoints; the session is the one the endpoint reuses.
   */
  async function refuseForDemoAccount(
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
  ): Promise<void> {
    if (!ctx.headers?.get("cookie")?.includes("session_token")) return;
    const current = await getSessionFromCtx(ctx);
    if (!current || !(await isDemoAccount(database, current.user.id))) return;
    (await log()).info(
      { reason: "auth.demo_refused", userId: current.user.id, path: ctx.path },
      "refused for a demo account",
    );
    throw new APIError("FORBIDDEN", {
      code: "FORBIDDEN",
      message: "Demo accounts are shared by every visitor, so this can't be changed here.",
    });
  }

  /**
   * "Try the demo as <role>" (AC18, ADR-017): with DEMO_MODE=true, a session for the seeded
   * demo account of that role, created by the library (so the session hooks, the privileged
   * cap and the cookie attributes are the usual ones) without a password: the accounts' own
   * passwords are random and unknown. Anything else is 404, the same as with DEMO_MODE off:
   * the role isn't one, or the account isn't in its seeded state (see `findDemoAccount`; it
   * never opens an account with a second factor). Rate limited per client address like
   * sign-in (`rateLimit.customRules`).
   */
  const demoSignIn = createAuthEndpoint(
    DEMO_SIGN_IN_PATH,
    { method: "POST", body: z.object({ role: z.unknown() }) },
    async (ctx) => {
      if (!config.DEMO_MODE) throw new APIError("NOT_FOUND");
      const role = z.enum(ORG_ROLES).safeParse(ctx.body.role);
      if (!role.success) {
        throw new APIError("BAD_REQUEST", {
          code: "VALIDATION_FAILED",
          message: "Choose one of the demo roles.",
        });
      }
      const found = await findDemoAccount(database, role.data, demoSite);
      const user = found ? await ctx.context.internalAdapter.findUserById(found.userId) : null;
      if (!user) {
        (await log()).warn(
          { reason: "auth.demo_unavailable", role: role.data },
          "demo account not in its seeded state",
        );
        throw new APIError("NOT_FOUND", {
          code: "NOT_FOUND",
          message: "This demo account isn't available right now. Try again later.",
        });
      }
      const session = await ctx.context.internalAdapter.createSession(user.id);
      if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
      await setSessionCookie(ctx, { session, user });
      (await log()).info(
        { reason: "auth.signed_in", method: "demo", userId: user.id },
        "signed in",
      );
      return ctx.json({ ok: true });
    },
  );
  const demoPlugin = {
    id: "hostel-demo-sign-in",
    endpoints: { demoSignIn },
  } satisfies BetterAuthPlugin;

  const policy = createAuthMiddleware(async (ctx) => {
    // A route with a parameter can't be listed in `disabledPaths` (see DISABLED_PATHS). The
    // code check stays callable from the server (no request), for `checkResetPassword` only.
    const internalCodeCheck = ctx.path === CHECK_CODE_PATH && !ctx.request;
    if (DISABLED_PATHS.includes(ctx.path) && !internalCodeCheck) throw new APIError("NOT_FOUND");

    // A privileged session past its cap is ended before any endpoint can use it. The session
    // read here is the one the endpoint reuses (ctx.context.session), so this adds no query.
    // /get-session resets that cache, so it is checked after it runs (`outcome`).
    if (ctx.path !== GET_SESSION_PATH && ctx.headers?.get("cookie")?.includes("session_token")) {
      if (await endIfPastCap(ctx, await getSessionFromCtx(ctx))) ctx.context.session = null;
    }

    if (DEMO_REFUSED_PATHS.includes(ctx.path)) await refuseForDemoAccount(ctx);

    const body = ctx.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== "object") return;

    // Five failed sign-ins per account + IP in 15 minutes, then 429 (AC4). A hook, so it holds
    // for the HTTP route and for auth.api calls alike (retro R17). Every attempt counts; a
    // success clears the counter (after hook), so what accumulates is a run of failures.
    if (ctx.path === SIGN_IN_PATH && typeof body.email === "string") {
      const result = await hitThrottle(
        database,
        signInKey(ctx, body.email),
        signInRule,
        clock.now(),
      );
      if (!result.allowed) {
        (await log()).warn(
          { reason: "auth.rate_limited", scope: "sign-in" },
          "sign-in rate limited",
        );
        const minutes = Math.ceil(result.retryAfterSeconds / 60);
        throw new APIError(
          "TOO_MANY_REQUESTS",
          {
            code: "RATE_LIMITED",
            message: `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
          },
          { "Retry-After": String(result.retryAfterSeconds) },
        );
      }
    }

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

    if (ctx.path === DISABLE_MFA_PATH) await checkDisableMfa(ctx);

    if (ctx.path === VERIFY_TOTP_PATH || ctx.path === VERIFY_BACKUP_CODE_PATH) {
      const request = await secondFactorRequest(ctx);
      if (request) {
        secondFactorRequests.set(ctx.context, request);
        if (ctx.path === VERIFY_TOTP_PATH && typeof body.code === "string") {
          await claimTotp(request, body.code);
        }
      }
      // Every sign-in asks for the second factor (AC6): a device is never trusted, and a
      // backup code always yields the session it was entered for.
      return {
        context: {
          body: {
            ...body,
            trustDevice: false,
            ...(ctx.path === VERIFY_BACKUP_CODE_PATH ? { disableSession: false } : {}),
          },
        },
      };
    }

    if (ctx.path === RESET_PATH) await checkResetPassword(body);
    if (ctx.path === VERIFY_EMAIL_PATH) await checkVerificationCode(body);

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

  /**
   * After each endpoint: log lines with reason codes (no email, code or token), and the end
   * of a run of failed sign-ins.
   */
  const outcome = createAuthMiddleware(async (ctx) => {
    const returned = ctx.context.returned;
    const failed = isAPIError(returned);
    const code = failed ? (returned.body?.code as string | undefined) : undefined;
    if (ctx.path === GET_SESSION_PATH && !failed && returned && typeof returned === "object") {
      const current = returned as { session: { token: string; absoluteExpiresAt?: unknown } };
      if (await endIfPastCap(ctx, current.session ? current : null)) return null;
    }
    const secondFactor = secondFactorRequests.get(ctx.context);
    if (ctx.path === VERIFY_TOTP_PATH || ctx.path === VERIFY_BACKUP_CODE_PATH) {
      const method = ctx.path === VERIFY_TOTP_PATH ? "totp" : "backup_code";
      if (failed) {
        if (secondFactor?.claim) await clearThrottle(database, secondFactor.claim);
        (await log()).warn(
          { reason: "auth.mfa_failed", method, code: code ?? returned.status },
          "second factor refused",
        );
      } else if (secondFactor?.enrolling) {
        await recordMfaChange(database, secondFactor.userId, "mfa.enabled", parentLogger);
      } else if (secondFactor?.signIn) {
        (await log()).info(
          { reason: "auth.signed_in", method, userId: secondFactor.userId },
          "signed in",
        );
      }
    } else if (ctx.path === DISABLE_MFA_PATH && !failed && secondFactor) {
      await recordMfaChange(database, secondFactor.userId, "mfa.disabled", parentLogger);
    }
    if (ctx.path === SIGN_IN_PATH) {
      const body = ctx.body as { email?: unknown } | undefined;
      if (failed) {
        if (code !== "RATE_LIMITED") {
          (await log()).warn(
            { reason: "auth.sign_in_failed", code: code ?? returned.status },
            "sign-in failed",
          );
        }
      } else if (typeof body?.email === "string") {
        await clearThrottle(database, signInKey(ctx, body.email));
        await pruneThrottles(database, new Date(clock.now().getTime() - THROTTLE_RETENTION_MS));
        // The two-factor plugin's own after hook (it runs after this one) swaps the session
        // for a challenge when the user has TOTP on; the sign-in completes at verify.
        const challenged =
          (ctx.context.newSession?.user as { twoFactorEnabled?: boolean | null } | undefined)
            ?.twoFactorEnabled === true;
        if (challenged) {
          (await log()).info({ reason: "auth.mfa_challenged" }, "second factor asked");
        } else {
          (await log()).info({ reason: "auth.signed_in" }, "signed in");
        }
      }
    } else if (ctx.path === "/sign-out" && !failed) {
      (await log()).info({ reason: "auth.signed_out" }, "signed out");
    } else if (ctx.path === RESET_PATH) {
      if (failed) {
        (await log()).warn(
          { reason: "auth.password_reset_failed", code: code ?? returned.status },
          "password reset failed",
        );
      } else {
        (await log()).info({ reason: "auth.password_reset" }, "password reset; all sessions ended");
      }
    }
  });

  const options = {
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
        twoFactor: schema.twoFactor,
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
      // Sliding: each use (at most once a day) moves the end to SESSION_DAYS from now.
      expiresIn: config.SESSION_DAYS * DAY_SECONDS,
      updateAge: DAY_SECONDS,
      additionalFields: {
        // The role this session acts in (identity-and-access-04); set by the server only.
        activeMembershipId: { type: "string", required: false, input: false },
        // The privileged cap (below); never accepted from a client.
        absoluteExpiresAt: { type: "date", required: false, input: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          // Owner/admin/platform roles: the session ends PRIVILEGED_SESSION_HOURS after sign-in
          // however active it is (doc 02 §2.8). The cap is stored on the row and enforced by
          // the hooks (`endIfPastCap`). `expires_at` keeps sliding as usual: capping it would
          // make the library refresh (write) the session on every request.
          before: async (session: { userId: string }) => {
            if (!(await isPrivilegedUser(database, session.userId))) return;
            const cap = new Date(
              clock.now().getTime() + config.PRIVILEGED_SESSION_HOURS * 3600_000,
            );
            return { data: { ...session, absoluteExpiresAt: cap } };
          },
        },
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      // The library's own per-IP limit on sign-in (any account, against password spraying);
      // the per account + IP limit is the hook above. Flood protection is the edge's (WAF).
      customRules: {
        [SIGN_IN_PATH]: {
          window: config.SIGN_IN_WINDOW_MINUTES * 60,
          max: config.SIGN_IN_MAX_PER_IP,
        },
        // The one-click demo sign-in gets the same per-address limit (ticket note).
        [DEMO_SIGN_IN_PATH]: {
          window: config.SIGN_IN_WINDOW_MINUTES * 60,
          max: config.SIGN_IN_MAX_PER_IP,
        },
      },
    },
    advanced: {
      // Native joins: the per-request session lookup is one query, session ⋈ user (getCtx).
      database: { joins: true },
      useSecureCookies: config.APP_ENV === "production",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      // The proxy resolves the client address from x-forwarded-for behind CloudFront and
      // overwrites this header, so rate limits key on the real client (src/lib/client-ip.ts).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    disabledPaths: [...DISABLED_PATHS],
    hooks: { before: policy, after: outcome },
    telemetry: { enabled: false },
    logger: {
      level: "warn",
      // The library's message only: its extra arguments (e.g. a failed query) can carry request
      // data, and a message that quotes a database error loses the statement values (R46).
      log: (level, message) => {
        const method = level === "error" ? "error" : level === "warn" ? "warn" : "info";
        (parentLogger ?? logger())[method](
          { reason: "auth.library" },
          sanitizeErrorMessage(message),
        );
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
          if (type === "email-verification") {
            await sendCode({ email, code: otp, purpose: type });
          } else if (type === "forget-password") {
            // A reset code goes out only for a real account: awaiting the mailer would make
            // that response slower than an unknown email's, telling them apart (AC5). For the
            // same reason the demo check happens after the response: a demo account's password
            // is never reset (ADR-021), so its code is never sent anywhere, captured mail
            // included, where a visitor could read it.
            runInBackground(
              (async () => {
                if (await isDemoEmail(database, email)) {
                  (await log()).info({ reason: "auth.demo_refused", scope: "reset" }, "no reset");
                  return;
                }
                await sendCode({ email, code: otp, purpose: type });
              })().catch(async () => {
                (await log()).error({ reason: "mail.send_failed" }, "reset code not sent");
              }),
            );
          }
        },
      }),
      // TOTP two-step sign-in (ADR-004, AC6): mandatory for owner/admin outside the demo and
      // platform roles (enforced by getCtx and the hooks above), optional for everyone else.
      // The secret and the 10 backup codes are stored encrypted with BETTER_AUTH_SECRET; a
      // backup code is removed when used. Enrolment only takes effect once a code from the
      // authenticator is confirmed. Limits: 3 code attempts per address per 10 s (the plugin's
      // HTTP limiter), 5 per sign-in challenge, and MFA_MAX_FAILURES wrong codes in a row lock
      // the account's second step for MFA_LOCKOUT_MINUTES.
      twoFactor({
        issuer: TOTP_ISSUER,
        totpOptions: { digits: 6, period: TOTP_PERIOD_SECONDS },
        backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
        accountLockout: {
          enabled: true,
          maxFailedAttempts: config.MFA_MAX_FAILURES,
          durationSeconds: config.MFA_LOCKOUT_MINUTES * 60,
        },
      }),
      demoPlugin,
      // Must stay last: it copies Set-Cookie from auth calls made in server actions.
      nextCookies(),
    ],
  } satisfies BetterAuthOptions;

  const instance = betterAuth(options);
  library.checkCode = ({ email, otp, type }) =>
    instance.api.checkVerificationOTP({ body: { email, otp, type } });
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
