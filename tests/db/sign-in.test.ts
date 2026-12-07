import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createAuth, type AuthConfig, type CodePurpose } from "@/server/identity/auth";
import { isPrivilegedUser } from "@/server/identity/privileged";
import { endSession, listUserSessions } from "@/server/identity/sessions";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { appDatabaseUrl } from "../support/database";

/**
 * Sign-in, rate limits, sessions and password reset against the real database, as app_rw
 * (identity-and-access-03). Requests go through Better Auth's HTTP handler, the path a browser
 * takes, so its own per-IP limiter and our hooks both run. Each test uses its own client
 * address (`x-hm-client-ip`, set by the proxy in the app) so counters never leak between tests.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 2 });
const database = drizzle({ client: pool, schema });
// A second "compute instance": its own pool and its own Better Auth instance.
const otherPool = new Pool({ connectionString: appDatabaseUrl(), max: 2 });
const otherDatabase = drizzle({ client: otherPool, schema });

const ORIGIN = "http://127.0.0.1:3000";
const config: AuthConfig = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-sign-in",
  BETTER_AUTH_URL: ORIGIN,
  APP_ENV: "test",
  OTP_VALID_MINUTES: 10,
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
/** Every log line, to check reason codes and that no email reaches the log. */
const logLines: string[] = [];
const logger = createLogger({
  level: "info",
  destination: {
    write: (line: string) => {
      logLines.push(line);
    },
  },
});
/**
 * Reset codes are mailed after the response (AC5 timing), once the background task has checked
 * the account isn't a shared demo account (identity-and-access-10); tests wait for those tasks
 * before looking for the code.
 */
const background: Promise<unknown>[] = [];
const runInBackground = (task: Promise<unknown>) => {
  background.push(task);
};
async function backgroundDone(): Promise<void> {
  await Promise.allSettled(background.splice(0));
}
const auth = createAuth({ database, config, sendCode, logger, runInBackground });
const otherAuth = createAuth({
  database: otherDatabase,
  config,
  sendCode,
  logger,
  runInBackground,
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const run = randomUUID().slice(0, 8);
let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}
function freshEmail(label = "user"): string {
  return `${label}-${run}-${next()}@sunrise.example`;
}
/** A client address of its own for each test. */
function freshIp(): string {
  const n = next();
  return `10.${(n >> 8) & 255}.${n & 255}.${Number.parseInt(run.slice(0, 2), 16)}`;
}

/** An IPv6 /64 of its own for each test (the interface half is up to the caller). */
function freshIpv6Prefix(): string {
  return `2001:db8:${run.slice(0, 4)}:${next().toString(16)}`;
}

const PASSWORD = "blue mango rides daily";

/** A verified user with a password and no membership: not privileged. */
async function createUser(email: string, password = PASSWORD): Promise<string> {
  const context = await auth.$context;
  const id = randomUUID();
  await database.insert(schema.user).values({ id, name: "Test User", email, emailVerified: true });
  await database.insert(schema.account).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: await context.password.hash(password),
  });
  return id;
}

/** A verified owner (signUpOwner): privileged through the membership trigger. */
async function createOwner(email: string): Promise<string> {
  const { userId } = await signUpOwner(
    { name: "Asha Rao", email, password: PASSWORD, orgName: `Owner PG ${run} ${next()}` },
    { auth, database },
  );
  await database.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
  return userId;
}

function post(
  instance: ReturnType<typeof createAuth>,
  path: string,
  body: Record<string, unknown>,
  ip: string,
  { origin = ORIGIN, cookie }: { origin?: string; cookie?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin,
    "x-hm-client-ip": ip,
  };
  if (cookie) headers.cookie = cookie;
  return instance.handler(
    new Request(`${origin}/api/auth${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function signIn(email: string, password: string, ip: string, instance = auth) {
  return post(instance, "/sign-in/email", { email, password }, ip);
}

/** `name=value` for the session cookie a response set. */
function sessionCookie(response: Response): string {
  const header = response.headers
    .getSetCookie()
    .find((cookie) => /^(__Secure-)?better-auth\.session_token=/.test(cookie));
  if (!header) throw new Error(`no session cookie (status ${response.status})`);
  return header.split(";")[0] ?? "";
}

async function sessionFor(cookie: string, instance = auth) {
  return instance.api.getSession({ headers: new Headers({ cookie }) });
}

async function sessionCount(userId: string): Promise<number> {
  const { rows } = await database.execute<{ n: string }>(
    sql`select count(*) as n from session where user_id = ${userId}`,
  );
  return Number(rows[0]?.n);
}

function lastCodeFor(email: string, purpose: CodePurpose): string {
  const message = sent.findLast((m) => m.email === email && m.purpose === purpose);
  if (!message) throw new Error(`no ${purpose} code sent to ${email}`);
  return message.code;
}

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await pool.end();
  await otherPool.end();
});

describe("sign-in (AC4)", () => {
  // AC4: no account enumeration through the response.
  it("answers an unknown email and a wrong password identically", async () => {
    const email = freshEmail();
    await createUser(email);
    const unknown = await signIn(freshEmail("nobody"), PASSWORD, freshIp());
    const wrong = await signIn(email, "not the right password at all", freshIp());
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(unknown.status);
    expect(await wrong.json()).toEqual(await unknown.json());
    // Nor through the headers: no cookie, no Retry-After, the same content type for both.
    for (const response of [unknown, wrong]) {
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get("retry-after")).toBeNull();
    }
    expect(unknown.headers.get("content-type")).toMatch(/^application\/json/);
    expect(wrong.headers.get("content-type")).toBe(unknown.headers.get("content-type"));
    const names = (response: Response) => [...response.headers.keys()].sort();
    expect(names(wrong)).toEqual(names(unknown));
  });

  // AC4
  it("signs in with the right password and sets a session cookie", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    const response = await signIn(` ${email.toUpperCase()} `, PASSWORD, freshIp());
    expect(response.status).toBe(200);
    expect((await sessionFor(sessionCookie(response)))?.user.id).toBe(userId);
  });

  // AC4: five failures per account + IP, then 429 with Retry-After, even for the right password.
  it("refuses the sixth attempt after five failures with 429 and Retry-After", async () => {
    const email = freshEmail();
    await createUser(email);
    const ip = freshIp();
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect((await signIn(email, `wrong password number ${attempt}`, ip)).status).toBe(401);
    }
    const sixth = await signIn(email, PASSWORD, ip);
    expect(sixth.status).toBe(429);
    const retryAfter = Number(sixth.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(15 * 60);
    expect(await sixth.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(sessionCookieOrNull(sixth)).toBeNull();
  });

  // AC4: the counter lives in the database, so a second app process sees it.
  it("keeps the counter in the database, shared by another instance", async () => {
    const email = freshEmail();
    await createUser(email);
    const ip = freshIp();
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect((await signIn(email, `wrong ${attempt} of five tries`, ip)).status).toBe(401);
    }
    const viaOther = await signIn(email, PASSWORD, ip, otherAuth);
    expect(viaOther.status).toBe(429);
    expect(Number(viaOther.headers.get("retry-after"))).toBeGreaterThan(0);

    // Stored hashed: the row names neither the email nor the address.
    const { rows } = await otherDatabase.execute<{ key: string; count: number }>(
      sql`select key, count from auth_throttles where key like 'sign-in:%' order by window_start desc`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(email);
    expect(JSON.stringify(rows)).not.toContain(ip);
  });

  // Observability: failures and limits are log lines with reason codes, never the email.
  it("logs sign-in failures and limits with reason codes and without the email", async () => {
    const email = freshEmail("logged");
    await createUser(email);
    const ip = freshIp();
    const from = logLines.length;
    for (let attempt = 1; attempt <= 6; attempt++) {
      await signIn(email, `wrong log attempt ${attempt}`, ip);
    }
    await signIn(freshEmail("logged-ok"), PASSWORD, freshIp());
    const lines = logLines.slice(from);
    const reasons = lines.map((line) => (JSON.parse(line) as { reason?: string }).reason);
    expect(reasons.filter((r) => r === "auth.sign_in_failed")).toHaveLength(6);
    expect(reasons).toContain("auth.rate_limited");
    expect(lines.join("\n")).not.toContain(email);
    expect(lines.join("\n")).not.toContain("wrong log attempt");
  });

  // AC4 + KD3: only the address the proxy resolved counts; a client's own x-forwarded-for
  // can't move it to a fresh bucket.
  it("ignores a client-sent x-forwarded-for when counting", async () => {
    const email = freshEmail();
    await createUser(email);
    const ip = freshIp();
    const attempt = (n: number, password: string) =>
      auth.handler(
        new Request(`${ORIGIN}/api/auth/sign-in/email`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            "x-hm-client-ip": ip,
            "x-forwarded-for": `198.18.0.${n}`,
          },
          body: JSON.stringify({ email, password }),
        }),
      );
    for (let n = 1; n <= 5; n++) expect((await attempt(n, `wrong try ${n} xx`)).status).toBe(401);
    expect((await attempt(6, PASSWORD)).status).toBe(429);
  });

  // AC4 (review B1): failures from anywhere in one IPv6 /64 count against one counter.
  it("counts failed sign-ins from one IPv6 /64 together", async () => {
    const email = freshEmail();
    await createUser(email);
    const prefix = freshIpv6Prefix();
    for (let attempt = 1; attempt <= 5; attempt++) {
      const ip = `${prefix}:${attempt.toString(16)}::${attempt}`;
      expect((await signIn(email, `wrong v6 attempt ${attempt}`, ip)).status).toBe(401);
    }
    expect((await signIn(email, PASSWORD, `${prefix}::beef`)).status).toBe(429);
    expect((await signIn(email, PASSWORD, `${freshIpv6Prefix()}::1`)).status).toBe(200);
  });

  // AC4: the key is account + IP: another address, or another account, is not blocked.
  it("blocks only that account from that address", async () => {
    const email = freshEmail();
    const neighbour = freshEmail();
    await createUser(email);
    await createUser(neighbour);
    const ip = freshIp();
    for (let attempt = 1; attempt <= 5; attempt++) {
      await signIn(email, `wrong attempt ${attempt} here`, ip);
    }
    expect((await signIn(email, PASSWORD, ip)).status).toBe(429);
    expect((await signIn(email, PASSWORD, freshIp())).status).toBe(200);
    expect((await signIn(neighbour, PASSWORD, ip)).status).toBe(200);
  });

  // AC4: a success ends the run of failures; the window ends after 15 minutes (fake clock).
  it("forgets failures after a success, and after the window", async () => {
    const email = freshEmail();
    await createUser(email);
    const ip = freshIp();
    for (let attempt = 1; attempt <= 4; attempt++) {
      await signIn(email, `wrong attempt ${attempt} here`, ip);
    }
    expect((await signIn(email, PASSWORD, ip)).status).toBe(200);
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect((await signIn(email, `again wrong ${attempt} here`, ip)).status).toBe(401);
    }
    expect((await signIn(email, PASSWORD, ip)).status).toBe(429);

    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    vi.setSystemTime(start.getTime() + 15 * MINUTE + 5_000);
    expect((await signIn(email, PASSWORD, ip)).status).toBe(200);
  });
});

function sessionCookieOrNull(response: Response): string | null {
  try {
    return sessionCookie(response);
  } catch {
    return null;
  }
}

describe("sessions (AC7)", () => {
  // AC7
  it("sets an httpOnly, SameSite=Lax session cookie, not Secure outside production", async () => {
    const email = freshEmail();
    await createUser(email);
    const response = await signIn(email, PASSWORD, freshIp());
    const header = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("better-auth.session_token="));
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    expect(header).not.toMatch(/Secure/i);
  });

  // AC7
  it("marks the cookie Secure when APP_ENV=production", async () => {
    const productionOrigin = "https://hostel.example";
    const productionAuth = createAuth({
      database,
      config: { ...config, APP_ENV: "production", BETTER_AUTH_URL: productionOrigin },
      sendCode,
      logger,
    });
    const email = freshEmail();
    await createUser(email);
    const response = await post(
      productionAuth,
      "/sign-in/email",
      { email, password: PASSWORD },
      freshIp(),
      { origin: productionOrigin },
    );
    expect(response.status).toBe(200);
    const header = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("__Secure-better-auth.session_token="));
    expect(header).toMatch(/;\s*Secure/i);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
  });

  // AC7: no session cache, so deleting the row ends access on the very next request.
  it("treats a deleted session row as signed out on the next request", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    const cookie = sessionCookie(await signIn(email, PASSWORD, freshIp()));
    expect(await sessionFor(cookie)).not.toBeNull();
    await database.delete(schema.session).where(eq(schema.session.userId, userId));
    expect(await sessionFor(cookie)).toBeNull();
  });

  // AC7: others slide: each use within 7 days extends it; 7 idle days end it (fake clock).
  it("slides a regular session to 7 days from the last use", async () => {
    const email = freshEmail();
    await createUser(email);
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const cookie = sessionCookie(await signIn(email, PASSWORD, freshIp()));

    vi.setSystemTime(start.getTime() + 6 * DAY);
    expect(await sessionFor(cookie)).not.toBeNull();
    vi.setSystemTime(start.getTime() + 12 * DAY);
    expect(await sessionFor(cookie)).not.toBeNull();
    vi.setSystemTime(start.getTime() + 12 * DAY + 7 * DAY + MINUTE);
    expect(await sessionFor(cookie)).toBeNull();
  });

  // AC7
  it("ends a regular session after 7 idle days", async () => {
    const email = freshEmail();
    await createUser(email);
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const cookie = sessionCookie(await signIn(email, PASSWORD, freshIp()));
    vi.setSystemTime(start.getTime() + 7 * DAY + MINUTE);
    expect(await sessionFor(cookie)).toBeNull();
  });

  // AC7: an owner's session ends 12 hours after sign-in, however active (fake clock).
  it("ends an owner's session 12 hours after sign-in, even when used", async () => {
    const email = freshEmail("owner");
    const userId = await createOwner(email);
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const cookie = sessionCookie(await signIn(email, PASSWORD, freshIp()));

    vi.setSystemTime(start.getTime() + 6 * HOUR);
    expect(await sessionFor(cookie)).not.toBeNull();
    vi.setSystemTime(start.getTime() + 12 * HOUR - MINUTE);
    expect(await sessionFor(cookie)).not.toBeNull();
    const [row] = await database
      .select({ cap: schema.session.absoluteExpiresAt })
      .from(schema.session)
      .where(eq(schema.session.userId, userId));
    expect(row?.cap?.getTime()).toBe(start.getTime() + 12 * HOUR);

    vi.setSystemTime(start.getTime() + 12 * HOUR + MINUTE);
    expect(await sessionFor(cookie)).toBeNull();
  });

  // AC7: platform roles are privileged too.
  it("caps a platform admin's session at 12 hours", async () => {
    const email = freshEmail("platform");
    const userId = await createUser(email);
    await database.insert(schema.platformRoles).values({ userId, role: "platform_admin" });
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const cookie = sessionCookie(await signIn(email, PASSWORD, freshIp()));
    vi.setSystemTime(start.getTime() + 11 * HOUR);
    expect(await sessionFor(cookie)).not.toBeNull();
    vi.setSystemTime(start.getTime() + 12 * HOUR + MINUTE);
    expect(await sessionFor(cookie)).toBeNull();
  });

  // AC7: owner/admin in any organisation counts (read through withUser); a warden does not.
  it("treats owners and admins as privileged, not wardens", async () => {
    const orgId = randomUUID();
    const warden = await createUser(freshEmail("warden"));
    const admin = await createUser(freshEmail("admin"));
    await withTenant(
      { orgId },
      async (tx) => {
        await tx
          .insert(schema.organizations)
          .values({ id: orgId, name: `Mixed ${run}`, slug: `mixed-${run}-${next()}` });
        await tx.insert(schema.memberships).values([
          { orgId, userId: warden, role: "warden", allProperties: true },
          { orgId, userId: admin, role: "admin", allProperties: true },
        ]);
      },
      database,
    );
    expect(await isPrivilegedUser(database, warden)).toBe(false);
    expect(await isPrivilegedUser(database, admin)).toBe(true);

    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const wardenEmail = (
      await database.select().from(schema.user).where(eq(schema.user.id, warden))
    )[0]?.email;
    const cookie = sessionCookie(await signIn(wardenEmail ?? "", PASSWORD, freshIp()));
    vi.setSystemTime(start.getTime() + 13 * HOUR);
    expect(await sessionFor(cookie)).not.toBeNull();
  });

  // AC7: the cap holds on every endpoint, not only get-session, and the row is deleted.
  it("refuses an owner's session past 12 hours on other endpoints too", async () => {
    const email = freshEmail("owner");
    const userId = await createOwner(email);
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const ip = freshIp();
    const cookie = sessionCookie(await signIn(email, PASSWORD, ip));
    vi.setSystemTime(start.getTime() + 12 * HOUR + MINUTE);
    const response = await post(
      auth,
      "/change-password",
      { currentPassword: PASSWORD, newPassword: "violet kites over the harbour" },
      ip,
      { cookie },
    );
    expect(response.status).toBe(401);
    expect(await sessionCount(userId)).toBe(0);
    expect((await signIn(email, PASSWORD, freshIp())).status).toBe(200);
  });

  // Sign-out deletes the session row.
  it("deletes the session on sign-out", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    const ip = freshIp();
    const cookie = sessionCookie(await signIn(email, PASSWORD, ip));
    expect(await sessionCount(userId)).toBe(1);
    const response = await post(auth, "/sign-out", {}, ip, { cookie });
    expect(response.status).toBe(200);
    expect(await sessionCount(userId)).toBe(0);
    expect(await sessionFor(cookie)).toBeNull();
  });
});

describe("account security: the user's sessions", () => {
  // Spec: the account security page lists the user's active sessions and can end any.
  it("lists only the user's own active sessions, without tokens", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    const other = freshEmail();
    await createUser(other);
    await signIn(email, PASSWORD, freshIp());
    await signIn(email, PASSWORD, freshIp());
    await signIn(other, PASSWORD, freshIp());
    const sessions = await listUserSessions(userId, { database });
    expect(sessions).toHaveLength(2);
    expect(Object.keys(sessions[0] ?? {})).not.toContain("token");
  });

  // Ending a session deletes it: that cookie is signed out on its next request.
  it("ends one session, and refuses another user's session as NOT_FOUND", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    const other = freshEmail();
    const otherId = await createUser(other);
    const first = sessionCookie(await signIn(email, PASSWORD, freshIp()));
    const second = sessionCookie(await signIn(email, PASSWORD, freshIp()));
    await signIn(other, PASSWORD, freshIp());
    const current = await sessionFor(first);
    const [othersSession] = await listUserSessions(otherId, { database });

    const error = await endSession(userId, othersSession?.id ?? "", { database, logger }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("NOT_FOUND");
    expect(await listUserSessions(otherId, { database })).toHaveLength(1);

    await endSession(userId, current?.session.id ?? "", { database, logger });
    expect(await sessionFor(first)).toBeNull();
    expect(await sessionFor(second)).not.toBeNull();
  });
});

describe("password reset by email code (AC5)", () => {
  const requestReset = async (email: string, ip: string) => {
    const response = await post(auth, "/email-otp/request-password-reset", { email }, ip);
    await backgroundDone();
    return response;
  };
  const reset = (email: string, otp: string, password: string, ip: string) =>
    post(auth, "/email-otp/reset-password", { email, otp, password }, ip);

  // AC5: no account enumeration through the reset request.
  it("answers an unknown email exactly like a known one, and mails only the known", async () => {
    const known = freshEmail();
    await createUser(known);
    const unknown = freshEmail("nobody");
    const forKnown = await requestReset(known, freshIp());
    const forUnknown = await requestReset(unknown, freshIp());
    expect(forUnknown.status).toBe(forKnown.status);
    expect(await forUnknown.json()).toEqual(await forKnown.json());
    expect(lastCodeFor(known, "forget-password")).toMatch(/^[0-9]{6}$/);
    expect(sent.some((m) => m.email === unknown)).toBe(false);
  });

  // AC5 (review): the response must not wait for the mail, or its timing tells a real account
  // (a code is sent) from an unknown one (nothing is sent).
  it("answers a reset request without waiting for the code to be mailed", async () => {
    let release = () => {};
    const mailerDone = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowMailer: typeof sendCode = async (message) => {
      sent.push(message);
      await mailerDone;
    };
    const slowAuth = createAuth({
      database,
      config,
      sendCode: slowMailer,
      logger,
      runInBackground,
    });
    const email = freshEmail();
    await createUser(email);
    const timedOut = new Promise<"timed out">((resolve) =>
      setTimeout(() => resolve("timed out"), 3000),
    );
    const response = await Promise.race([
      post(slowAuth, "/email-otp/request-password-reset", { email }, freshIp()),
      timedOut,
    ]);
    release();
    expect(response).not.toBe("timed out");
    expect((response as Response).status).toBe(200);
    await backgroundDone();
    expect(lastCodeFor(email, "forget-password")).toMatch(/^[0-9]{6}$/);
  });

  // AC5: a valid code sets the new password (policy applied) and ends every session.
  it("sets the new password with a valid code and deletes every session", async () => {
    const email = freshEmail();
    const userId = await createUser(email);
    await signIn(email, PASSWORD, freshIp());
    await signIn(email, PASSWORD, freshIp());
    expect(await sessionCount(userId)).toBe(2);

    const ip = freshIp();
    await requestReset(email, ip);
    const code = lastCodeFor(email, "forget-password");
    const weak = await reset(email, code, "short one", ip);
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ code: "WEAK_PASSWORD" });

    const newPassword = "violet kites over the harbour";
    expect((await reset(email, code, newPassword, ip)).status).toBe(200);
    expect(await sessionCount(userId)).toBe(0);
    expect((await signIn(email, PASSWORD, freshIp())).status).toBe(401);
    expect((await signIn(email, newPassword, freshIp())).status).toBe(200);
  });

  // AC5: three wrong codes invalidate it.
  it("invalidates the code after three wrong attempts", async () => {
    const email = freshEmail();
    await createUser(email);
    await requestReset(email, freshIp());
    const code = lastCodeFor(email, "forget-password");
    const wrong = code === "000000" ? "111111" : "000000";
    const newPassword = "violet kites over the harbour";
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await reset(email, wrong, newPassword, freshIp());
      expect(await response.json()).toMatchObject({ code: "INVALID_OTP" });
    }
    // Even the right code is refused now, with the one answer every bad code gets.
    const late = await reset(email, code, newPassword, freshIp());
    expect(late.status).toBe(400);
    expect(await late.json()).toMatchObject({ code: "INVALID_OTP" });
    expect((await signIn(email, PASSWORD, freshIp())).status).toBe(200);
  });

  // AC5: a code older than OTP_VALID_MINUTES is rejected (fake clock).
  it("rejects an expired code", async () => {
    const email = freshEmail();
    await createUser(email);
    const start = new Date();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await requestReset(email, freshIp());
    const code = lastCodeFor(email, "forget-password");
    vi.setSystemTime(start.getTime() + 10 * MINUTE + 5_000);
    const response = await reset(email, code, "violet kites over the harbour", freshIp());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_OTP" });
    expect((await signIn(email, PASSWORD, freshIp())).status).toBe(200);
  });
});

describe("sign-up rate limit (signUpOwner RATE_LIMITED)", () => {
  // [added] KD1 from ticket 02: owner sign-ups per client IP are limited.
  it("refuses a sign-up past the hourly limit for one address with RATE_LIMITED", async () => {
    const ip = freshIp();
    const input = () => ({
      name: "Asha Rao",
      email: freshEmail("signup"),
      password: PASSWORD,
      orgName: `Limit PG ${run} ${next()}`,
    });
    const deps = { auth, database, logger, clientIp: ip, maxSignUpsPerHour: 2 };
    await signUpOwner(input(), deps);
    await signUpOwner(input(), deps);
    const refused = input();
    const error = await signUpOwner(refused, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("RATE_LIMITED");
    expect((error as AppError).message).toMatch(/minute/);
    const [created] = await database
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, refused.email));
    expect(created).toBeUndefined();
    // Another address is not affected.
    await expect(signUpOwner(input(), { ...deps, clientIp: freshIp() })).resolves.toMatchObject({
      slug: expect.any(String),
    });
  });

  // AC4 (review B1): one IPv6 client controls a whole /64, so the limit counts the /64.
  it("counts two IPv6 addresses in one /64 as one address, and another /64 apart", async () => {
    const prefix = freshIpv6Prefix();
    const input = () => ({
      name: "Asha Rao",
      email: freshEmail("signup6"),
      password: PASSWORD,
      orgName: `Limit6 PG ${run} ${next()}`,
    });
    const deps = { auth, database, logger, maxSignUpsPerHour: 2 };
    await signUpOwner(input(), { ...deps, clientIp: `${prefix}::1` });
    await signUpOwner(input(), { ...deps, clientIp: `${prefix}:0:0:0:2` });
    const error = await signUpOwner(input(), {
      ...deps,
      clientIp: `${prefix}:aaaa:bbbb:cccc:dddd`,
    }).catch((e: unknown) => e);
    expect((error as AppError).code).toBe("RATE_LIMITED");
    await expect(
      signUpOwner(input(), { ...deps, clientIp: `${freshIpv6Prefix()}::1` }),
    ).resolves.toMatchObject({ slug: expect.any(String) });
  });

  // AC4 (review B1): an IPv4-mapped IPv6 address is the same client as the IPv4 address.
  it("counts ::ffff:a.b.c.d as a.b.c.d", async () => {
    const ip = freshIp();
    const input = () => ({
      name: "Asha Rao",
      email: freshEmail("signup-mapped"),
      password: PASSWORD,
      orgName: `Mapped PG ${run} ${next()}`,
    });
    const deps = { auth, database, logger, maxSignUpsPerHour: 2 };
    await signUpOwner(input(), { ...deps, clientIp: ip });
    await signUpOwner(input(), { ...deps, clientIp: `::ffff:${ip}` });
    const error = await signUpOwner(input(), { ...deps, clientIp: `::FFFF:${ip}` }).catch(
      (e: unknown) => e,
    );
    expect((error as AppError).code).toBe("RATE_LIMITED");
  });
});
