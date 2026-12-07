import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createAuth, type AuthConfig } from "@/server/identity/auth";
import { loadCtx, resolveCtx, type SessionUser } from "@/server/identity/ctx";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { appDatabaseUrl } from "../support/database";
import { base32Decode, keyFromUri, totpCode, totpStep, unusedTotpCode } from "../support/totp";

/**
 * TOTP two-step sign-in against the real database, as app_rw (identity-and-access-06, AC6):
 * enrolment, the sign-in challenge (TOTP or an unused backup code), limits, turning it off,
 * the audit rows, and getCtx's enforcement for owners and admins. Requests go through Better
 * Auth's HTTP handler, as a browser's do, so the library's limiter and our hooks both run;
 * each request names its own client address unless a test is about one address.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 3 });
const database = drizzle({ client: pool, schema });

const ORIGIN = "http://127.0.0.1:3000";
const MFA_MAX_FAILURES = 3;
const config: AuthConfig = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-mfa-tests",
  BETTER_AUTH_URL: ORIGIN,
  APP_ENV: "test",
  OTP_VALID_MINUTES: 10,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 30,
  MFA_MAX_FAILURES,
  MFA_LOCKOUT_MINUTES: 15,
};
const logLines: string[] = [];
const logger = createLogger({
  level: "info",
  destination: {
    write: (line: string) => {
      logLines.push(line);
    },
  },
});
const auth = createAuth({ database, config, sendCode: async () => {}, logger });

const run = randomUUID().slice(0, 8);
let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}
function freshEmail(label = "user"): string {
  return `${label}-${run}-${next()}@mfa.example`;
}
function freshIp(): string {
  const n = next();
  return `10.${200 + ((n >> 8) & 31)}.${n & 255}.${Number.parseInt(run.slice(0, 2), 16)}`;
}

const PASSWORD = "blue mango rides daily";

/** Cookies as a browser keeps them: later Set-Cookie headers replace or delete earlier ones. */
class Jar {
  private readonly values = new Map<string, string>();
  take(response: Response): this {
    for (const header of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = header.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (!value || expired) this.values.delete(name);
      else this.values.set(name, value);
    }
    return this;
  }
  has(fragment: string): boolean {
    return [...this.values.keys()].some((name) => name.includes(fragment));
  }
  header(): string {
    return [...this.values].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

function post(path: string, body: Record<string, unknown>, jar?: Jar, ip = freshIp()) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: ORIGIN,
    "x-hm-client-ip": ip,
  };
  const cookie = jar?.header();
  if (cookie) headers.cookie = cookie;
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

async function sessionOf(jar: Jar) {
  return auth.api.getSession({ headers: new Headers({ cookie: jar.header() }) });
}

async function twoFactorEnabled(userId: string): Promise<boolean> {
  const [row] = await database
    .select({ enabled: schema.user.twoFactorEnabled })
    .from(schema.user)
    .where(eq(schema.user.id, userId));
  return Boolean(row?.enabled);
}

async function twoFactorRows(userId: string) {
  return database.select().from(schema.twoFactor).where(eq(schema.twoFactor.userId, userId));
}

/** A verified owner of a new (non-demo) organisation. */
async function createOwner(email = freshEmail("owner")) {
  const result = await signUpOwner(
    { name: "Asha Rao", email, password: PASSWORD, orgName: `MFA PG ${run} ${next()}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return { ...result, email };
}

/** A verified user with a password and no membership. */
async function createUser(email = freshEmail()): Promise<{ userId: string; email: string }> {
  const context = await auth.$context;
  const userId = randomUUID();
  await database
    .insert(schema.user)
    .values({ id: userId, name: "Test User", email, emailVerified: true });
  await database.insert(schema.account).values({
    id: randomUUID(),
    accountId: userId,
    providerId: "credential",
    userId,
    password: await context.password.hash(PASSWORD),
  });
  return { userId, email };
}

async function addMembership(
  orgId: string,
  userId: string,
  role: (typeof schema.ORG_ROLE_VALUES)[number],
): Promise<string> {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .insert(schema.memberships)
        .values({ orgId, userId, role, allProperties: true })
        .returning({ id: schema.memberships.id });
      return row!.id;
    },
    database,
  );
}

async function demoOrganisation(): Promise<{ orgId: string; slug: string }> {
  const orgId = randomUUID();
  const slug = `demo-mfa-${run}-${next()}`;
  await database
    .insert(schema.organizations)
    .values({ id: orgId, name: `Demo ${slug}`, slug, isDemo: true });
  return { orgId, slug };
}

/** A warden of a new organisation (MFA optional for them). */
async function createWarden() {
  const owner = await createOwner();
  const warden = await createUser(freshEmail("warden"));
  await addMembership(owner.orgId, warden.userId, "warden");
  return { ...warden, orgId: owner.orgId, slug: owner.slug };
}

/** Signs in by password where no second factor is asked; returns the browser's jar. */
async function signedIn(email: string): Promise<Jar> {
  const response = await post("/sign-in/email", { email, password: PASSWORD });
  expect(response.status).toBe(200);
  const jar = new Jar().take(response);
  expect(jar.has("session_token")).toBe(true);
  return jar;
}

/** Enrolment as the setup page does it: password → URI + backup codes → a code confirms. */
async function enrol(jar: Jar) {
  const enable = await post("/two-factor/enable", { password: PASSWORD }, jar);
  expect(enable.status).toBe(200);
  const body = (await enable.json()) as { totpURI: string; backupCodes: string[] };
  const key = keyFromUri(body.totpURI);
  const confirm = await post("/two-factor/verify-totp", { code: await unusedTotpCode(key) }, jar);
  expect(confirm.status).toBe(200);
  jar.take(confirm);
  return { key, uri: body.totpURI, backupCodes: body.backupCodes };
}

/** Password step of a sign-in for an enrolled user: the challenge, no session yet. */
async function challenge(email: string, jar = new Jar()) {
  const response = await post("/sign-in/email", { email, password: PASSWORD }, jar);
  jar.take(response);
  return { response, jar };
}

async function auditRows(orgId: string, userId: string, action: string) {
  return withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<Record<string, unknown>>(
          sql`select * from audit_log where entity_id = ${userId} and action = ${action}`,
        )
      ).rows,
    database,
  );
}

function session(userId: string, overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    sessionId: `s-${userId}`,
    userId,
    name: userId,
    email: `${userId}@session.example`,
    emailVerified: true,
    twoFactorEnabled: false,
    activeMembershipId: null,
    ...overrides,
  };
}

afterAll(() => pool.end());

describe("enrolment (AC6)", () => {
  // AC6: a TOTP authenticator for "Hostel Management", 10 one-time backup codes; nothing is on
  // until a correct code proves the authenticator works.
  it("turns two-step sign-in on only after a correct code from the authenticator", async () => {
    const { userId, email } = await createOwner();
    const jar = await signedIn(email);
    const enable = await post("/two-factor/enable", { password: PASSWORD }, jar);
    expect(enable.status).toBe(200);
    const { totpURI, backupCodes } = (await enable.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const uri = new URL(totpURI);
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.searchParams.get("issuer")).toBe("Hostel Management");
    expect(decodeURIComponent(uri.pathname)).toContain(email);
    expect(backupCodes).toHaveLength(10);
    expect(new Set(backupCodes).size).toBe(10);
    expect(await twoFactorEnabled(userId)).toBe(false);

    const key = keyFromUri(totpURI);
    const wrong = String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, "0");
    const refused = await post("/two-factor/verify-totp", { code: wrong }, jar);
    expect(refused.status).toBe(401);
    expect(await twoFactorEnabled(userId)).toBe(false);

    const confirmed = await post(
      "/two-factor/verify-totp",
      { code: await unusedTotpCode(key) },
      jar,
    );
    expect(confirmed.status).toBe(200);
    expect(await twoFactorEnabled(userId)).toBe(true);
    const [row] = await twoFactorRows(userId);
    expect(row?.verified).toBe(true);
    // The session goes on (the library replaces it with one for the updated user).
    expect((await sessionOf(jar.take(confirmed)))?.user.id).toBe(userId);
  });

  // AC6 + AC20: the secret and the backup codes are stored encrypted, never in plain text.
  it("stores the TOTP secret and backup codes encrypted", async () => {
    const { userId, email } = await createOwner();
    const { key, backupCodes } = await enrol(await signedIn(email));
    const [row] = await twoFactorRows(userId);
    const plainSecret = base32Decode(key).toString("utf8");
    expect(row?.secret).not.toContain(plainSecret);
    expect(row?.secret).not.toContain(key);
    for (const code of backupCodes) expect(row?.backupCodes).not.toContain(code);
  });

  // AC20 (decision): MFA is a user-level change; one mfa.enabled row in each organisation where
  // the user has an active membership, with no secret, key or backup code in it.
  it("audits mfa.enabled once in each of the user's organisations, without secrets", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await addMembership(other.orgId, owner.userId, "warden");
    const jar = await signedIn(owner.email);
    const { key, backupCodes } = await enrol(jar);

    const here = await auditRows(owner.orgId, owner.userId, "mfa.enabled");
    const there = await auditRows(other.orgId, owner.userId, "mfa.enabled");
    expect(here).toHaveLength(1);
    expect(there).toHaveLength(1);
    expect(here[0]).toMatchObject({
      actor_user_id: owner.userId,
      actor_role: "owner",
      entity_type: "user",
      entity_id: owner.userId,
    });
    expect(there[0]).toMatchObject({ actor_role: "warden" });
    const text = JSON.stringify([...here, ...there]);
    expect(text).not.toContain(key);
    for (const code of backupCodes) expect(text).not.toContain(code);
    // A code checked again with the session is no new enrolment: no second row.
    const again = await post("/two-factor/verify-totp", { code: await unusedTotpCode(key) }, jar);
    expect(again.status).toBe(200);
    expect(await auditRows(owner.orgId, owner.userId, "mfa.enabled")).toHaveLength(1);
  });

  // An enrolled user can't silently replace the authenticator by enabling again.
  it("refuses a second enrolment once two-step sign-in is on", async () => {
    const { email } = await createOwner();
    const jar = await signedIn(email);
    await enrol(jar);
    const again = await post("/two-factor/enable", { password: PASSWORD }, jar);
    expect(again.status).toBe(400);
  });

  // Enabling re-checks the password (re-authentication).
  it("refuses to start enrolment without the right password", async () => {
    const { email } = await createOwner();
    const jar = await signedIn(email);
    const response = await post("/two-factor/enable", { password: "not my password at all" }, jar);
    expect(response.status).toBe(400);
  });
});

describe("sign-in with two-step sign-in on (AC6)", () => {
  // AC6: the password alone gives no session; the response asks for the second factor.
  it("asks for a code after the password and sets no session", async () => {
    const { email } = await createOwner();
    await enrol(await signedIn(email));
    const { response, jar } = await challenge(email);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true });
    expect(jar.has("session_token")).toBe(false);
    expect(await sessionOf(jar)).toBeNull();
  });

  // AC6: a valid TOTP completes the sign-in; a wrong one doesn't.
  it("signs in with a valid TOTP and refuses a wrong one", async () => {
    const { userId, email } = await createOwner();
    const { key } = await enrol(await signedIn(email));
    const { jar } = await challenge(email);
    const wrong = String((Number(totpCode(key)) + 7) % 1_000_000).padStart(6, "0");
    const refused = await post("/two-factor/verify-totp", { code: wrong }, jar);
    expect(refused.status).toBe(401);
    expect(jar.take(refused).has("session_token")).toBe(false);

    const accepted = await post(
      "/two-factor/verify-totp",
      { code: await unusedTotpCode(key) },
      jar,
    );
    expect(accepted.status).toBe(200);
    expect((await sessionOf(jar.take(accepted)))?.user.id).toBe(userId);
    expect(logLines.some((line) => line.includes("auth.signed_in"))).toBe(true);
  });

  // AC6 (NIST SP 800-63B: a TOTP is accepted only once): a code seen once can't sign in again.
  it("accepts each TOTP only once", async () => {
    const { email } = await createOwner();
    const { key } = await enrol(await signedIn(email));
    const code = await unusedTotpCode(key);
    const first = await challenge(email);
    expect((await post("/two-factor/verify-totp", { code }, first.jar)).status).toBe(200);
    const second = await challenge(email);
    const replay = await post("/two-factor/verify-totp", { code }, second.jar);
    expect(replay.status).toBe(401);
    expect(second.jar.take(replay).has("session_token")).toBe(false);
  });

  // AC6: an unused backup code signs in; the same code a second time fails.
  it("accepts an unused backup code once", async () => {
    const { userId, email } = await createOwner();
    const { backupCodes } = await enrol(await signedIn(email));
    const code = backupCodes[0]!;
    const first = await challenge(email);
    const accepted = await post("/two-factor/verify-backup-code", { code }, first.jar);
    expect(accepted.status).toBe(200);
    expect((await sessionOf(first.jar.take(accepted)))?.user.id).toBe(userId);

    const second = await challenge(email);
    const reused = await post("/two-factor/verify-backup-code", { code }, second.jar);
    expect(reused.status).toBe(401);
    expect(second.jar.take(reused).has("session_token")).toBe(false);
    // Another unused code still works.
    const other = await post(
      "/two-factor/verify-backup-code",
      { code: backupCodes[1]! },
      second.jar,
    );
    expect(other.status).toBe(200);
  });

  // AC6 "every sign-in asks": "trust this device" is not offered and not honoured.
  it("ignores a request to trust the device", async () => {
    const { email } = await createOwner();
    const { key } = await enrol(await signedIn(email));
    const { jar } = await challenge(email);
    const accepted = await post(
      "/two-factor/verify-totp",
      { code: await unusedTotpCode(key), trustDevice: true },
      jar,
    );
    expect(accepted.status).toBe(200);
    expect(jar.take(accepted).has("trust_device")).toBe(false);
    const again = await challenge(email, jar);
    expect(await again.response.json()).toMatchObject({ twoFactorRedirect: true });
  });

  // AC6 (rate-limited): one address gets three code attempts per 10 seconds, then 429.
  it("limits code attempts per client address", async () => {
    const { email } = await createOwner();
    await enrol(await signedIn(email));
    const { jar } = await challenge(email);
    const ip = freshIp();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      statuses.push((await post("/two-factor/verify-totp", { code: "000000" }, jar, ip)).status);
    }
    expect(statuses.slice(0, 3).every((status) => status === 401 || status === 400)).toBe(true);
    expect(statuses[3]).toBe(429);
  });

  // AC6 (rate-limited): after MFA_MAX_FAILURES wrong codes in a row, across challenges and
  // addresses, the account's second step is locked for MFA_LOCKOUT_MINUTES, right code or not.
  it("locks the second step after MFA_MAX_FAILURES wrong codes", async () => {
    const { email } = await createOwner();
    const { key, backupCodes } = await enrol(await signedIn(email));
    for (let attempt = 0; attempt < MFA_MAX_FAILURES; attempt++) {
      const { jar } = await challenge(email);
      const response = await post("/two-factor/verify-backup-code", { code: "AAAAA-BBBBB" }, jar);
      expect(response.status).toBe(401);
    }
    const { jar } = await challenge(email);
    const locked = await post("/two-factor/verify-totp", { code: await unusedTotpCode(key) }, jar);
    expect(locked.status).toBe(429);
    const lockedBackup = await post(
      "/two-factor/verify-backup-code",
      { code: backupCodes[0]! },
      jar,
    );
    expect(lockedBackup.status).toBe(429);
    expect(jar.take(lockedBackup).has("session_token")).toBe(false);
  });
});

describe("turning two-step sign-in off (AC6)", () => {
  // AC6: owner/admin in a non-demo organisation → MFA_REQUIRED; it stays on.
  it("refuses an owner with MFA_REQUIRED", async () => {
    const { userId, email } = await createOwner();
    const jar = await signedIn(email);
    await enrol(jar);
    const response = await post("/two-factor/disable", { password: PASSWORD }, jar);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "MFA_REQUIRED" });
    expect(await twoFactorEnabled(userId)).toBe(true);
    expect(await twoFactorRows(userId)).toHaveLength(1);
    expect(logLines.some((line) => line.includes("auth.mfa_required"))).toBe(true);
  });

  // AC6: the rule follows the role, not the organisation the request came from: a warden who
  // is an admin elsewhere is refused too.
  it("refuses a user who is an admin in any non-demo organisation", async () => {
    const warden = await createWarden();
    const other = await createOwner();
    await addMembership(other.orgId, warden.userId, "admin");
    const jar = await signedIn(warden.email);
    await enrol(jar);
    const response = await post("/two-factor/disable", { password: PASSWORD }, jar);
    expect(response.status).toBe(403);
    expect(await twoFactorEnabled(warden.userId)).toBe(true);
  });

  // AC6: a warden may turn it off, with the password; the next sign-in asks for nothing more.
  it("lets a warden turn it off with the password, and audits it", async () => {
    const warden = await createWarden();
    const jar = await signedIn(warden.email);
    const { key, backupCodes } = await enrol(jar);

    const wrong = await post("/two-factor/disable", { password: "not my password at all" }, jar);
    expect(wrong.status).toBe(400);
    expect(await twoFactorEnabled(warden.userId)).toBe(true);

    const response = await post("/two-factor/disable", { password: PASSWORD }, jar);
    expect(response.status).toBe(200);
    expect(await twoFactorEnabled(warden.userId)).toBe(false);
    expect(await twoFactorRows(warden.userId)).toHaveLength(0);

    const rows = await auditRows(warden.orgId, warden.userId, "mfa.disabled");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: warden.userId, actor_role: "warden" });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(key);
    for (const code of backupCodes) expect(text).not.toContain(code);

    const { response: signIn, jar: next } = await challenge(warden.email);
    expect(await signIn.json()).not.toMatchObject({ twoFactorRedirect: true });
    expect(next.has("session_token")).toBe(true);
  });

  // Nothing to turn off is not an "mfa.disabled" event.
  it("refuses to turn off what isn't on, without an audit row", async () => {
    const warden = await createWarden();
    const jar = await signedIn(warden.email);
    const response = await post("/two-factor/disable", { password: PASSWORD }, jar);
    expect(response.status).toBe(400);
    expect(await auditRows(warden.orgId, warden.userId, "mfa.disabled")).toHaveLength(0);
  });

  // AC20: no secret, code or key reaches a log line.
  it("never logs a key or a backup code", async () => {
    const { email } = await createOwner();
    const { key, backupCodes, uri } = await enrol(await signedIn(email));
    const { jar } = await challenge(email);
    await post("/two-factor/verify-backup-code", { code: backupCodes[2]! }, jar);
    const logs = logLines.join("\n");
    expect(logs).not.toContain(key);
    expect(logs).not.toContain(uri);
    for (const code of backupCodes) expect(logs).not.toContain(code);
  });
});

describe("getCtx enforcement (AC6)", () => {
  // AC6: an owner without TOTP gets no context in their organisation until they enrol.
  it("requires TOTP of an owner, and lets them in once it is on", async () => {
    const owner = await createOwner();
    expect(await resolveCtx(database, session(owner.userId), owner.slug)).toEqual({
      status: "mfa-required",
    });
    const enrolled = await resolveCtx(
      database,
      session(owner.userId, { twoFactorEnabled: true }),
      owner.slug,
    );
    expect(enrolled.status).toBe("ok");
  });

  // AC6: an admin too.
  it("requires TOTP of an admin", async () => {
    const owner = await createOwner();
    const admin = await createUser();
    await addMembership(owner.orgId, admin.userId, "admin");
    expect((await resolveCtx(database, session(admin.userId), owner.slug)).status).toBe(
      "mfa-required",
    );
  });

  // AC6: others may enrol voluntarily; a warden without TOTP gets in.
  it("doesn't require TOTP of a warden", async () => {
    const warden = await createWarden();
    expect((await resolveCtx(database, session(warden.userId), warden.slug)).status).toBe("ok");
  });

  // ADR-021: the demo organisation's owner and admin are not asked for MFA.
  it("doesn't require TOTP of a demo organisation's owner", async () => {
    const demo = await demoOrganisation();
    const owner = await createUser();
    await addMembership(demo.orgId, owner.userId, "owner");
    expect((await resolveCtx(database, session(owner.userId), demo.slug)).status).toBe("ok");
  });

  // AC6 "before reaching any /o/… page": an owner elsewhere is asked even where they are a warden.
  it("requires TOTP in every organisation of a user who is an owner somewhere", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await addMembership(other.orgId, owner.userId, "warden");
    expect((await resolveCtx(database, session(owner.userId), other.slug)).status).toBe(
      "mfa-required",
    );
  });

  // ADR-004: platform roles need MFA too.
  it("requires TOTP of a platform role holder", async () => {
    const warden = await createWarden();
    await database
      .insert(schema.platformRoles)
      .values({ userId: warden.userId, role: "support_operator" });
    expect((await resolveCtx(database, session(warden.userId), warden.slug)).status).toBe(
      "mfa-required",
    );
  });

  // AC8 first: an organisation the user isn't in stays a 404, MFA or not.
  it("answers not-found before mfa-required for someone else's organisation", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    expect(await resolveCtx(database, session(owner.userId), other.slug)).toEqual({
      status: "not-found",
    });
  });

  // AC6 through a real session: the enrolment flag comes from the session's user row.
  it("reads the enrolment from the Better Auth session", async () => {
    const owner = await createOwner();
    const jar = await signedIn(owner.email);
    const deps = { auth, database, headers: new Headers({ cookie: jar.header() }) };
    expect((await loadCtx(deps, owner.slug)).status).toBe("mfa-required");
    await enrol(jar);
    const after = { ...deps, headers: new Headers({ cookie: jar.header() }) };
    expect((await loadCtx(after, owner.slug)).status).toBe("ok");
  });
});

// Migration 0012: one authenticator row per user, so concurrent enrolments can't leave two.
describe("two_factor table", () => {
  it("holds at most one row per user", async () => {
    const { userId } = await createUser();
    const row = () => ({
      id: randomUUID(),
      secret: "x",
      backupCodes: "y",
      userId,
      verified: false,
    });
    await database.insert(schema.twoFactor).values(row());
    await expect(database.insert(schema.twoFactor).values(row())).rejects.toThrow();
  });
});

// The test helper itself: the step arithmetic the e2e suite relies on.
describe("test TOTP helper", () => {
  it("matches the RFC 6238 SHA-1 test vector", () => {
    // RFC 6238 appendix B: key "12345678901234567890", T = 59 s → 94287082 (8 digits) → 287082.
    const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(totpCode(key, totpStep(59_000))).toBe("287082");
  });
});
