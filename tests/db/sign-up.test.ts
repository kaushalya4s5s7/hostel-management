import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createAuth, DISABLED_PATHS, type CodePurpose } from "@/server/identity/auth";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";

/**
 * Sign-up, verification and the password policy against the real database, as app_rw
 * (identity-and-access-02). The main pool has one connection, so a query on the pool inside
 * the sign-up transaction would hang instead of silently running outside it (retro R10).
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
const database = drizzle({ client: pool, schema });
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const raceDatabase = drizzle({ client: racePool, schema });
const admin = new Client({ connectionString: adminDatabaseUrl() });

const OTP_VALID_MINUTES = 10;
const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-sign-up",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  APP_ENV: "test" as const,
  OTP_VALID_MINUTES,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 30,
  MFA_MAX_FAILURES: 10,
  MFA_LOCKOUT_MINUTES: 15,
};

type SentCode = { email: string; code: string; purpose: CodePurpose };
const sent: SentCode[] = [];
const sendCode = async (message: SentCode) => {
  sent.push(message);
};
// Auth log lines (reason codes) are checked in tests/db/sign-in.test.ts; silent here.
const logger = createLogger({ level: "silent" });
const auth = createAuth({ database, config, sendCode, logger });
const raceAuth = createAuth({ database: raceDatabase, config, sendCode, logger });

const run = randomUUID().slice(0, 8);
let counter = 0;
/** A fresh, unique owner for each test. */
function owner(overrides: Partial<{ email: string; password: string; orgName: string }> = {}) {
  counter += 1;
  return {
    name: "Asha Rao",
    email: `owner-${run}-${counter}@sunrise.example`,
    password: "blue mango rides daily",
    orgName: `Sunrise PG ${run} ${counter}`,
    ...overrides,
  };
}

function lastCodeFor(email: string, purpose: CodePurpose = "email-verification"): string {
  const message = sent.findLast((m) => m.email === email && m.purpose === purpose);
  if (!message) throw new Error(`no ${purpose} code sent to ${email}`);
  return message.code;
}

async function userByEmail(email: string) {
  const [row] = await database.select().from(schema.user).where(eq(schema.user.email, email));
  return row;
}

/** A distinct client address per request, so the library's rate limits never mix tests. */
function clientIp(): string {
  const byte = () => Math.floor(Math.random() * 256);
  return `198.18.${byte()}.${byte()}`;
}

/** One request through Better Auth's HTTP handler, as a browser on the app's origin sends it. */
async function http(
  method: "GET" | "POST",
  path: string,
  options: { body?: Record<string, unknown>; cookie?: string } = {},
): Promise<Response> {
  // The address the proxy resolves (src/proxy.ts); its own bucket per request here.
  const headers: Record<string, string> = {
    origin: config.BETTER_AUTH_URL,
    "x-hm-client-ip": clientIp(),
  };
  if (options.body) headers["content-type"] = "application/json";
  if (options.cookie) headers.cookie = options.cookie;
  return auth.handler(
    new Request(`${config.BETTER_AUTH_URL}/api/auth${path}`, {
      method,
      headers,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    }),
  );
}

/** A verified owner, signed in over HTTP: the session cookie to send back. */
async function signedInOwner(input = owner()): Promise<{ cookie: string; userId: string }> {
  const { userId } = await signUpOwner(input, { auth, database });
  await auth.api.verifyEmailOTP({ body: { email: input.email, otp: lastCodeFor(input.email) } });
  const response = await http("POST", "/sign-in/email", {
    body: { email: input.email, password: input.password },
  });
  expect(response.status).toBe(200);
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");
  return { cookie, userId };
}

async function sessionsOf(userId: string): Promise<number> {
  const { rows } = await database.execute<{ n: string }>(
    sql`select count(*) as n from session where user_id = ${userId}`,
  );
  return Number(rows[0]?.n);
}

/** The code an endpoint failed with: Better Auth's APIError body code, or our AppError code. */
async function failureCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    const body = (error as { body?: { code?: string } }).body;
    if (body?.code) return body.code;
    throw error;
  }
  throw new Error("expected a failure");
}

beforeAll(async () => {
  await admin.connect();
  // A fault injected for one email pattern only: memberships insert fails for those users, so
  // AC1 can watch a sign-up fail after the user and organisation rows were written.
  await admin.query(`
    create or replace function test_fail_midway() returns trigger language plpgsql as $$
    begin
      if exists (select 1 from "user" where id = new.user_id and email like 'fail-midway-%') then
        raise exception 'injected failure';
      end if;
      return new;
    end $$`);
  await admin.query(`
    create trigger test_fail_midway before insert on memberships
      for each row execute function test_fail_midway()`);
});

afterAll(async () => {
  await admin.query("drop trigger if exists test_fail_midway on memberships");
  await admin.query("drop function if exists test_fail_midway()");
  await admin.end();
  await pool.end();
  await racePool.end();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("signUpOwner (AC1)", () => {
  // AC1
  it("creates the user, the organisation, an owner membership and one audit row", async () => {
    const input = owner({ orgName: `Sunrise PG ${run}` });
    const result = await signUpOwner(input, { auth, database });
    const slug = `sunrise-pg-${run}`;
    expect(result.slug).toBe(slug);

    const created = await userByEmail(input.email);
    expect(created).toMatchObject({ id: result.userId, name: "Asha Rao", emailVerified: false });

    const [org] = await database
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, result.orgId));
    expect(org).toMatchObject({ name: input.orgName, slug, isDemo: false });

    const { rows: accounts } = await database.execute<{ provider_id: string; password: string }>(
      sql`select provider_id, password from account where user_id = ${result.userId}`,
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.provider_id).toBe("credential");
    expect(accounts[0]?.password).not.toContain(input.password);

    const inTenant = await withTenant(
      { orgId: result.orgId },
      async (tx) => ({
        memberships: await tx.select().from(schema.memberships),
        audit: await tx.select().from(schema.auditLog),
      }),
      database,
    );
    expect(inTenant.memberships).toEqual([
      expect.objectContaining({
        userId: result.userId,
        role: "owner",
        allProperties: true,
        status: "active",
        revokedAt: null,
      }),
    ]);
    expect(inTenant.audit).toEqual([
      expect.objectContaining({
        action: "organization.created",
        entityType: "organization",
        entityId: result.orgId,
        actorUserId: result.userId,
        actorRole: "owner",
      }),
    ]);
    // No password or hash reaches the audit trail (AC20).
    expect(JSON.stringify(inTenant.audit)).not.toContain(input.password);
  });

  // AC1: `Sunrise PG` → `sunrise-pg`, then `sunrise-pg-2` for a second organisation.
  it("gives a second organisation with the same name the next suffix", async () => {
    const name = `Twin Stay ${run}`;
    const first = await signUpOwner(owner({ orgName: name }), { auth, database });
    const second = await signUpOwner(owner({ orgName: name }), { auth, database });
    expect(first.slug).toBe(`twin-stay-${run}`);
    expect(second.slug).toBe(`twin-stay-${run}-2`);
  });

  // AC1 edge case: a race for one name ends with distinct slugs, not a failure.
  it("gives concurrent sign-ups for one name distinct slugs", async () => {
    const name = `Race Hostel ${run}`;
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        signUpOwner(owner({ orgName: name }), { auth: raceAuth, database: raceDatabase }),
      ),
    );
    expect(results.map((r) => r.slug).sort()).toEqual([
      `race-hostel-${run}`,
      `race-hostel-${run}-2`,
      `race-hostel-${run}-3`,
    ]);
  });

  // AC1: all or nothing.
  it("leaves no user, organisation, membership or audit row when it fails part-way", async () => {
    const input = owner({
      email: `fail-midway-${run}@sunrise.example`,
      orgName: `Half Built ${run}`,
    });
    await expect(signUpOwner(input, { auth, database })).rejects.toThrow();
    expect(await userByEmail(input.email)).toBeUndefined();
    const orgs = await database
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.name, input.orgName));
    expect(orgs).toEqual([]);
    expect(sent.some((m) => m.email === input.email)).toBe(false);
  });

  // AC1 + edge case: `A@X.com ` and `a@x.com` are the same account.
  it("normalises the email and refuses one that is taken with EMAIL_TAKEN", async () => {
    const email = `Case-${run}@Sunrise.Example`;
    const first = await signUpOwner(owner({ email: `  ${email} ` }), { auth, database });
    expect(await userByEmail(email.toLowerCase())).toMatchObject({ id: first.userId });

    const again = owner({ email: email.toUpperCase(), orgName: `Second Try ${run}` });
    expect(await failureCode(signUpOwner(again, { auth, database }))).toBe("EMAIL_TAKEN");
    const orgs = await database
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.name, again.orgName));
    expect(orgs).toEqual([]);
  });

  // AC1 + AC3: the verification code goes out after the sign-up commits.
  it("sends a verification code to the new owner", async () => {
    const input = owner();
    await signUpOwner(input, { auth, database });
    expect(lastCodeFor(input.email)).toMatch(/^[0-9]{6}$/);
  });
});

describe("password policy enforced by the server (AC2)", () => {
  // AC2: an owner's role requires MFA, so 8 characters are enough and 7 are not.
  it("applies the MFA-protected rule to an owner's sign-up, whatever the client sent", async () => {
    expect(await failureCode(signUpOwner(owner({ password: "qz7 vk9" }), { auth, database }))).toBe(
      "WEAK_PASSWORD",
    );
    await expect(
      signUpOwner(owner({ password: "qz7 vk9x" }), { auth, database }),
    ).resolves.toMatchObject({ slug: expect.any(String) });
  });

  // AC2
  it("rejects a common password at sign-up with WEAK_PASSWORD and a reason", async () => {
    const input = owner({ password: "Password123" });
    try {
      await signUpOwner(input, { auth, database });
      throw new Error("expected WEAK_PASSWORD");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("WEAK_PASSWORD");
      expect((error as AppError).fieldErrors?.password?.[0]).toMatch(/common/i);
    }
    expect(await userByEmail(input.email)).toBeUndefined();
  });

  // AC2: reset goes through Better Auth; its hook applies the same policy.
  it("applies the policy to a password reset by email code", async () => {
    const input = owner();
    const { orgId, userId } = await signUpOwner(input, { auth, database });
    // A member whose role doesn't require MFA (here: the owner moved to warden) and who has no
    // TOTP gets the single-factor rule (15).
    await withTenant(
      { orgId },
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ role: "warden" })
          .where(eq(schema.memberships.userId, userId)),
      database,
    );
    const otp = await auth.api.createVerificationOTP({
      body: { email: input.email, type: "forget-password" },
    });
    const reset = (password: string) =>
      auth.api.resetPasswordEmailOTP({ body: { email: input.email, otp, password } });
    expect(await failureCode(reset("qz7 vk9 short"))).toBe("WEAK_PASSWORD");
    expect(await failureCode(reset("1234567890qwerty"))).toBe("WEAK_PASSWORD");
    await expect(reset("purple elephants dance at noon")).resolves.toMatchObject({
      success: true,
    });
  });

  // AC2: an owner holds a role that requires MFA, so 8 characters are enough on reset even
  // before TOTP is enrolled (the cross-organisation membership lookup, identity-and-access-04).
  it("allows 8 characters on reset for an owner, whose role requires MFA", async () => {
    const input = owner();
    await signUpOwner(input, { auth, database });
    const otp = await auth.api.createVerificationOTP({
      body: { email: input.email, type: "forget-password" },
    });
    const reset = (password: string) =>
      auth.api.resetPasswordEmailOTP({ body: { email: input.email, otp, password } });
    expect(await failureCode(reset("qz7 vk9"))).toBe("WEAK_PASSWORD");
    await expect(reset("qz7 vk9x")).resolves.toMatchObject({ success: true });
  });

  // AC2: with TOTP enrolled, 8 characters are enough on reset.
  it("allows 8 characters on reset once the account has MFA", async () => {
    const input = owner();
    const { userId } = await signUpOwner(input, { auth, database });
    await database
      .update(schema.user)
      .set({ twoFactorEnabled: true })
      .where(eq(schema.user.id, userId));
    const otp = await auth.api.createVerificationOTP({
      body: { email: input.email, type: "forget-password" },
    });
    await expect(
      auth.api.resetPasswordEmailOTP({ body: { email: input.email, otp, password: "qz7 vk9x" } }),
    ).resolves.toMatchObject({ success: true });
  });

  // AC2: the library's own sign-up and code sign-in would skip the policy and the
  // organisation; they are switched off.
  it("refuses Better Auth's own sign-up and email-code sign-in endpoints", async () => {
    const post = (path: string, body: Record<string, string>) =>
      auth.handler(
        new Request(`${config.BETTER_AUTH_URL}/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: config.BETTER_AUTH_URL },
          body: JSON.stringify(body),
        }),
      );
    const mallory = `mallory-${run}@evil.example`;
    for (const path of ["/sign-up/email", "/sign-in/email-otp"]) {
      const response = await post(path, {
        name: "Mallory",
        email: mallory,
        password: "x",
        otp: "000000",
      });
      expect(response.status).toBe(404);
    }
    expect(await userByEmail(mallory)).toBeUndefined();
    // The 404s are the switch, not a wrong base path: an offered endpoint answers.
    const offered = await post("/email-otp/send-verification-otp", {
      email: mallory,
      type: "email-verification",
    });
    expect(offered.status).toBe(200);
  });
});

describe("password reset never tells whether an account exists (AC5, AC2)", () => {
  /** Ten characters: enough for an MFA account (8), too short for a single-factor one (15). */
  const TEN = "qz7 vk9 ab";
  const wrongCode = (code: string) => (code === "000000" ? "111111" : "000000");

  async function requestResetCode(email: string): Promise<string> {
    return auth.api.createVerificationOTP({ body: { email, type: "forget-password" } });
  }

  // AC5 + AC2: a wrong or expired code gets one answer, whoever the email belongs to. Before the
  // fix the policy ran first with a minimum read from the account (15, or 8 with MFA), so the
  // same request answered WEAK_PASSWORD for one account and INVALID_OTP for another.
  it("answers a wrong or expired code identically for unknown, ordinary, MFA and platform accounts", async () => {
    const unknown = `nobody-${run}@sunrise.example`;

    const ordinary = owner();
    await signUpOwner(ordinary, { auth, database });
    const ordinaryCode = await requestResetCode(ordinary.email);

    const noCode = owner();
    await signUpOwner(noCode, { auth, database });

    const mfa = owner();
    const mfaUser = await signUpOwner(mfa, { auth, database });
    await database
      .update(schema.user)
      .set({ twoFactorEnabled: true })
      .where(eq(schema.user.id, mfaUser.userId));
    const mfaCode = await requestResetCode(mfa.email);

    const platform = owner();
    const platformUser = await signUpOwner(platform, { auth, database });
    await admin.query(
      "insert into platform_roles (user_id, role) values ($1, 'support_operator')",
      [platformUser.userId],
    );
    const platformCode = await requestResetCode(platform.email);

    const expired = owner();
    await signUpOwner(expired, { auth, database });
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const expiredCode = await requestResetCode(expired.email);
    vi.setSystemTime(start.getTime() + OTP_VALID_MINUTES * 60_000 + 5_000);

    const attempts: Array<[string, string]> = [
      [unknown, "000000"],
      [noCode.email, "000000"],
      [ordinary.email, wrongCode(ordinaryCode)],
      [mfa.email, wrongCode(mfaCode)],
      [platform.email, wrongCode(platformCode)],
      [expired.email, expiredCode],
    ];
    const answers: Array<{ email: string; status: number; body: string }> = [];
    for (const [email, otp] of attempts) {
      const response = await http("POST", "/email-otp/reset-password", {
        body: { email, otp, password: TEN },
      });
      answers.push({ email, status: response.status, body: await response.text() });
    }
    const first = answers[0];
    expect(first?.status).toBe(400);
    expect(JSON.parse(first?.body ?? "{}")).toMatchObject({ code: "INVALID_OTP" });
    for (const answer of answers) {
      expect({ status: answer.status, body: answer.body }, answer.email).toEqual({
        status: first?.status,
        body: first?.body,
      });
    }
  });

  // AC2: once the code is right, the account's own minimum applies, and the code survives.
  it("applies the account's minimum after a correct code, without using the code up", async () => {
    const input = owner();
    const { orgId, userId } = await signUpOwner(input, { auth, database });
    // A single-factor account (warden, no TOTP), so its own minimum is 15: an owner's role
    // requires MFA and would accept 10 characters (identity-and-access-04).
    await withTenant(
      { orgId },
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ role: "warden" })
          .where(eq(schema.memberships.userId, userId)),
      database,
    );
    const otp = await requestResetCode(input.email);
    const tooShort = await http("POST", "/email-otp/reset-password", {
      body: { email: input.email, otp, password: TEN },
    });
    expect(tooShort.status).toBe(400);
    expect(await tooShort.json()).toMatchObject({ code: "WEAK_PASSWORD" });
    const ok = await http("POST", "/email-otp/reset-password", {
      body: { email: input.email, otp, password: "purple elephants dance at noon" },
    });
    expect(ok.status).toBe(200);
  });

  // AC2: rules that hold for every account answer before the code is looked at.
  it("refuses a password too weak for any account before checking the code", async () => {
    const response = await http("POST", "/email-otp/reset-password", {
      body: { email: `nobody-else-${run}@sunrise.example`, otp: "000000", password: "qz7 vk9" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "WEAK_PASSWORD" });
  });
});

describe("endpoints this product does not offer (AC2)", () => {
  /** How to call each switched-off endpoint as the library would serve it. */
  const calls: Record<string, { method: "GET" | "POST"; url: string; routePath: string }> = {
    "/sign-up/email": { method: "POST", url: "/sign-up/email", routePath: "/sign-up/email" },
    "/sign-in/email-otp": {
      method: "POST",
      url: "/sign-in/email-otp",
      routePath: "/sign-in/email-otp",
    },
    "/send-verification-email": {
      method: "POST",
      url: "/send-verification-email",
      routePath: "/send-verification-email",
    },
    "/verify-email": {
      method: "GET",
      url: "/verify-email?token=abc",
      routePath: "/verify-email",
    },
    "/request-password-reset": {
      method: "POST",
      url: "/request-password-reset",
      routePath: "/request-password-reset",
    },
    "/reset-password": { method: "POST", url: "/reset-password", routePath: "/reset-password" },
    "/reset-password/:token": {
      method: "GET",
      url: "/reset-password/some-token?callbackURL=%2F",
      routePath: "/reset-password/:token",
    },
    "/change-email": { method: "POST", url: "/change-email", routePath: "/change-email" },
    "/email-otp/request-email-change": {
      method: "POST",
      url: "/email-otp/request-email-change",
      routePath: "/email-otp/request-email-change",
    },
    "/email-otp/change-email": {
      method: "POST",
      url: "/email-otp/change-email",
      routePath: "/email-otp/change-email",
    },
    "/forget-password/email-otp": {
      method: "POST",
      url: "/forget-password/email-otp",
      routePath: "/forget-password/email-otp",
    },
    "/email-otp/check-verification-otp": {
      method: "POST",
      url: "/email-otp/check-verification-otp",
      routePath: "/email-otp/check-verification-otp",
    },
    // AC6 (identity-and-access-06): email codes are never a second factor (ADR-004), the key is
    // shown once at enrolment, and backup codes are issued once (no regeneration in Phase 1).
    "/two-factor/send-otp": {
      method: "POST",
      url: "/two-factor/send-otp",
      routePath: "/two-factor/send-otp",
    },
    "/two-factor/verify-otp": {
      method: "POST",
      url: "/two-factor/verify-otp",
      routePath: "/two-factor/verify-otp",
    },
    "/two-factor/get-totp-uri": {
      method: "POST",
      url: "/two-factor/get-totp-uri",
      routePath: "/two-factor/get-totp-uri",
    },
    "/two-factor/generate-backup-codes": {
      method: "POST",
      url: "/two-factor/generate-backup-codes",
      routePath: "/two-factor/generate-backup-codes",
    },
  };

  // Every entry is tested, and every test is an entry: removing either one fails here.
  it("lists exactly the switched-off endpoints this table calls", () => {
    expect([...DISABLED_PATHS].sort()).toEqual(Object.keys(calls).sort());
  });

  const routes = new Set(
    Object.values(auth.api).map((endpoint) => (endpoint as { path?: string }).path),
  );

  for (const [path, call] of Object.entries(calls)) {
    // AC2: the 404 is the switch, not an unknown route: the library does serve this path.
    it(`answers 404 on ${call.method} ${path}`, async () => {
      expect(routes.has(call.routePath)).toBe(true);
      const { cookie } = await signedInOwner();
      const response = await http(call.method, call.url, {
        cookie,
        ...(call.method === "POST"
          ? {
              body: {
                name: "Mallory",
                email: `mallory-${run}-${counter}@evil.example`,
                newEmail: `mallory-new-${run}-${counter}@evil.example`,
                password: "purple elephants dance at noon",
                newPassword: "purple elephants dance at noon",
                otp: "000000",
                token: "some-token",
              },
            }
          : {}),
      });
      expect(response.status).toBe(404);
    });
  }
});

describe("changing a password over HTTP (AC2)", () => {
  // AC2: the policy holds for a signed-in user too, whatever the client sent.
  it("refuses a too-short new password with WEAK_PASSWORD and keeps the old one", async () => {
    const input = owner();
    const { cookie } = await signedInOwner(input);
    const response = await http("POST", "/change-password", {
      cookie,
      body: { currentPassword: input.password, newPassword: "qz7 vk9" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "WEAK_PASSWORD" });
    const again = await http("POST", "/sign-in/email", {
      body: { email: input.email, password: input.password },
    });
    expect(again.status).toBe(200);
  });

  // AC2: setting a first password is server-only in the library; no client can reach it.
  it("offers no set-password endpoint", async () => {
    const { cookie } = await signedInOwner();
    const response = await http("POST", "/set-password", {
      cookie,
      body: { newPassword: "qz7 vk9" },
    });
    expect(response.status).toBe(404);
  });
});

describe("email verification (AC3)", () => {
  // AC3: no session for an unverified user, so nothing but /verify-email is reachable.
  it("refuses to sign in an unverified user and creates no session", async () => {
    const input = owner();
    const { userId } = await signUpOwner(input, { auth, database });
    expect(
      await failureCode(
        auth.api.signInEmail({ body: { email: input.email, password: input.password } }),
      ),
    ).toBe("EMAIL_NOT_VERIFIED");
    expect(await sessionsOf(userId)).toBe(0);
  });

  // AC3
  it("verifies the email with the correct code, after which sign-in works", async () => {
    const input = owner();
    const { userId } = await signUpOwner(input, { auth, database });
    await auth.api.verifyEmailOTP({
      body: { email: ` ${input.email.toUpperCase()} `, otp: lastCodeFor(input.email) },
    });
    expect(await userByEmail(input.email)).toMatchObject({ emailVerified: true });
    await expect(
      auth.api.signInEmail({ body: { email: input.email, password: input.password } }),
    ).resolves.toMatchObject({ user: { id: userId } });
    expect(await sessionsOf(userId)).toBeGreaterThan(0);
  });

  // AC3: codes are kept hashed; the database never holds one in clear.
  it("stores the code hashed", async () => {
    const input = owner();
    await signUpOwner(input, { auth, database });
    const code = lastCodeFor(input.email);
    const { rows } = await database.execute<{ value: string }>(
      sql`select value from verification where identifier = ${`email-verification-otp-${input.email}`}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.value).not.toContain(code);
  });

  // AC3: three wrong codes invalidate it; even the right code fails afterwards.
  it("invalidates the code after three wrong attempts", async () => {
    const input = owner();
    await signUpOwner(input, { auth, database });
    const code = lastCodeFor(input.email);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(
        await failureCode(auth.api.verifyEmailOTP({ body: { email: input.email, otp: wrong } })),
      ).toBe("INVALID_OTP");
    }
    // An exhausted code gets the one answer every bad code gets (no account oracle).
    expect(
      await failureCode(auth.api.verifyEmailOTP({ body: { email: input.email, otp: code } })),
    ).toBe("INVALID_OTP");
    expect(await userByEmail(input.email)).toMatchObject({ emailVerified: false });
  });

  // AC3: valid for OTP_VALID_MINUTES (fake clock), rejected after.
  it("accepts a code just inside its validity and rejects one older than 10 minutes", async () => {
    const fresh = owner();
    const stale = owner();
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await signUpOwner(fresh, { auth, database });
    await signUpOwner(stale, { auth, database });

    vi.setSystemTime(start.getTime() + OTP_VALID_MINUTES * 60_000 - 5_000);
    await auth.api.verifyEmailOTP({ body: { email: fresh.email, otp: lastCodeFor(fresh.email) } });
    expect(await userByEmail(fresh.email)).toMatchObject({ emailVerified: true });

    vi.setSystemTime(start.getTime() + OTP_VALID_MINUTES * 60_000 + 5_000);
    expect(
      await failureCode(
        auth.api.verifyEmailOTP({ body: { email: stale.email, otp: lastCodeFor(stale.email) } }),
      ),
    ).toBe("INVALID_OTP");
    expect(await userByEmail(stale.email)).toMatchObject({ emailVerified: false });
  });

  // AC3 + AC5 (ticket 02 review N1): an expired or used-up code exists only for a real
  // account, so every refused code gets one answer, whoever the email belongs to.
  it("answers every refused verification code identically over HTTP", async () => {
    const verify = (email: string, otp: string) =>
      http("POST", "/email-otp/verify-email", { body: { email, otp } });

    const unknown = await verify(`nobody-verify-${run}@sunrise.example`, "123456");

    const noCode = owner();
    await signUpOwner(noCode, { auth, database });
    await database.execute(
      sql`delete from verification where identifier = ${`email-verification-otp-${noCode.email}`}`,
    );
    const withoutCode = await verify(noCode.email, "123456");

    const exhaustedOwner = owner();
    await signUpOwner(exhaustedOwner, { auth, database });
    const code = lastCodeFor(exhaustedOwner.email);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 3; attempt++) await verify(exhaustedOwner.email, wrong);
    const exhausted = await verify(exhaustedOwner.email, code);

    const staleOwner = owner();
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await signUpOwner(staleOwner, { auth, database });
    vi.setSystemTime(start.getTime() + OTP_VALID_MINUTES * 60_000 + 5_000);
    const expired = await verify(staleOwner.email, lastCodeFor(staleOwner.email));
    vi.useRealTimers();

    const answers = await Promise.all(
      [unknown, withoutCode, exhausted, expired].map(async (response) => ({
        status: response.status,
        body: await response.json(),
      })),
    );
    expect(answers[0]).toMatchObject({ status: 400, body: { code: "INVALID_OTP" } });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  // AC3: only verification and reset codes exist; a code for any other purpose is refused.
  it("refuses to issue sign-in or change-email codes", async () => {
    const input = owner();
    await signUpOwner(input, { auth, database });
    for (const type of ["sign-in", "change-email"] as const) {
      await expect(
        auth.api.sendVerificationOTP({ body: { email: input.email, type } }),
      ).rejects.toMatchObject({ status: "BAD_REQUEST" });
    }
    expect(sent.filter((m) => m.email === input.email).map((m) => m.purpose)).toEqual([
      "email-verification",
    ]);
  });
});
