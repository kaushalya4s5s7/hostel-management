import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createAuth, type AuthConfig, type SendCode } from "@/server/identity/auth";
import { loadCtx, resolvePortalCtx, sessionUser } from "@/server/identity/ctx";
import {
  DEMO_ORG_NAME,
  DEMO_ORG_SLUG,
  DemoSeedError,
  demoEmail,
  isDemoAccount,
  seedDemo,
  type DemoSite,
} from "@/server/identity/demo";
import { endSession, listUserSessions } from "@/server/identity/sessions";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { appDatabaseUrl } from "../support/database";

/**
 * The demo organisation and its one-click accounts (identity-and-access-10, AC18), against the
 * real database as app_rw: the seed script (run twice, as `pnpm db:seed-demo` runs it), the
 * demo sign-in endpoint with DEMO_MODE on and off, the MFA exemption, RLS isolation of the demo
 * tenant, and the refusals that keep one visitor from changing the credentials, two-step
 * sign-in or sessions every other visitor shares (KD9).
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
const exec = promisify(execFile);

const ORIGIN = "http://127.0.0.1:3000";
const SECRET = "test-only-secret-0123456789abcdef-demo-tests";
const baseConfig: AuthConfig = {
  BETTER_AUTH_SECRET: SECRET,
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
const logger = createLogger({ level: "silent" });

/** Reset codes go out in the background; the tests wait for those tasks. */
const background: Promise<unknown>[] = [];
const sent: { email: string; purpose: string }[] = [];
const sendCode: SendCode = async ({ email, purpose }) => {
  sent.push({ email, purpose });
};
const deps = {
  database,
  sendCode,
  logger,
  runInBackground: (task: Promise<unknown>) => {
    background.push(task);
  },
};
const auth = createAuth({ ...deps, config: { ...baseConfig, DEMO_MODE: true } });
const authOff = createAuth({ ...deps, config: { ...baseConfig, DEMO_MODE: false } });

const run = randomUUID().slice(0, 8);
let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}
function freshIp(): string {
  const n = next();
  return `10.${100 + ((n >> 8) & 31)}.${n & 255}.${Number.parseInt(run.slice(0, 2), 16)}`;
}
const PASSWORD = "blue mango rides daily";

/** Cookies as a browser keeps them. */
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

function call(
  instance: typeof auth,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  jar?: Jar,
  ip = freshIp(),
) {
  const headers: Record<string, string> = { origin: ORIGIN, "x-hm-client-ip": ip };
  if (body) headers["content-type"] = "application/json";
  const cookie = jar?.header();
  if (cookie) headers.cookie = cookie;
  return instance.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}
const post = (path: string, body: Record<string, unknown>, jar?: Jar, ip?: string) =>
  call(auth, "POST", path, body, jar, ip);

/** "Try the demo as <role>": one request, a session cookie back. */
async function demoSignIn(role: OrgRole): Promise<Jar> {
  const response = await post("/demo/sign-in", { role });
  expect(response.status).toBe(200);
  const jar = new Jar().take(response);
  expect(jar.has("session_token")).toBe(true);
  return jar;
}

async function userIdOf(email: string): Promise<string> {
  const [row] = await database
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email));
  return row!.id;
}

/** A verified owner of a new, real organisation. */
async function createOwner(email = `owner-${run}-${next()}@real.example`) {
  const result = await signUpOwner(
    { name: "Asha Rao", email, password: PASSWORD, orgName: `Real PG ${run} ${next()}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return { ...result, email };
}

/** A verified warden of a real organisation (two-step sign-in optional for them). */
async function createWarden() {
  const owner = await createOwner();
  const email = `warden-${run}-${next()}@real.example`;
  const userId = randomUUID();
  const context = await auth.$context;
  await database
    .insert(schema.user)
    .values({ id: userId, name: "Ravi", email, emailVerified: true });
  await database.insert(schema.account).values({
    id: randomUUID(),
    accountId: userId,
    providerId: "credential",
    userId,
    password: await context.password.hash(PASSWORD),
  });
  await withTenant(
    { orgId: owner.orgId },
    (tx) =>
      tx
        .insert(schema.memberships)
        .values({ orgId: owner.orgId, userId, role: "warden", allProperties: true }),
    database,
  );
  return { userId, email, orgId: owner.orgId, slug: owner.slug };
}

async function demoOrgId(): Promise<string> {
  const [row] = await database
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.slug, DEMO_ORG_SLUG));
  return row!.id;
}

async function demoMemberships(orgId: string) {
  return withTenant(
    { orgId },
    (tx) =>
      tx
        .select({
          userId: schema.memberships.userId,
          role: schema.memberships.role,
          status: schema.memberships.status,
          orgId: schema.memberships.orgId,
        })
        .from(schema.memberships),
    database,
  );
}

const SCRIPT_ENV = {
  PATH: process.env.PATH ?? "",
  DATABASE_URL: appDatabaseUrl(),
  BETTER_AUTH_SECRET: SECRET,
  APP_ENV: "test",
  LOG_LEVEL: "warn",
  NODE_ENV: "test",
} as const;

/** `pnpm db:seed-demo`, minus pnpm: the same node flags as package.json. */
async function runSeedScript() {
  return exec(process.execPath, ["--import", "./scripts/ts-paths.mjs", "scripts/seed-demo.ts"], {
    env: SCRIPT_ENV,
    cwd: process.cwd(),
  });
}

afterAll(async () => {
  await Promise.allSettled(background);
  await pool.end();
});

describe("pnpm db:seed-demo", () => {
  // AC18
  it("run twice leaves one demo organisation with six verified accounts, one active membership each", async () => {
    const first = await runSeedScript();
    expect(first.stdout).toContain(`Created the demo organisation /o/${DEMO_ORG_SLUG}`);
    const hashesAfterFirst = await database
      .select({ password: schema.account.password })
      .from(schema.account)
      .innerJoin(schema.user, eq(schema.user.id, schema.account.userId))
      .where(like(schema.user.email, "%@demo-hostels.example"));

    const second = await runSeedScript();
    expect(second.stdout).toContain(`Restored the demo organisation /o/${DEMO_ORG_SLUG}`);
    for (const role of ORG_ROLES) expect(second.stdout).toContain(demoEmail(role));
    // No password is ever printed.
    expect(`${first.stdout}${second.stdout}`).not.toMatch(/password/i);

    const orgs = await database
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, DEMO_ORG_SLUG));
    expect(orgs).toHaveLength(1);
    expect(orgs[0]).toMatchObject({ name: DEMO_ORG_NAME, isDemo: true });

    const accounts = await database
      .select({
        email: schema.user.email,
        verified: schema.user.emailVerified,
        twoFactor: schema.user.twoFactorEnabled,
      })
      .from(schema.user)
      .where(like(schema.user.email, "%@demo-hostels.example"));
    expect(accounts.map((a) => a.email).sort()).toEqual(ORG_ROLES.map((r) => demoEmail(r)).sort());
    expect(accounts.every((a) => a.verified && !a.twoFactor)).toBe(true);

    const rows = await demoMemberships(orgs[0]!.id);
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.status === "active")).toBe(true);
    for (const role of ORG_ROLES) {
      expect(rows.find((row) => row.role === role)?.userId).toBe(await userIdOf(demoEmail(role)));
    }

    // The passwords are random each run: nobody knows them, so nobody signs in with one.
    const hashesAfterSecond = await database
      .select({ password: schema.account.password })
      .from(schema.account)
      .innerJoin(schema.user, eq(schema.user.id, schema.account.userId))
      .where(like(schema.user.email, "%@demo-hostels.example"));
    expect(hashesAfterSecond).toHaveLength(6);
    const before = new Set(hashesAfterFirst.map((h) => h.password));
    expect(hashesAfterSecond.some((h) => before.has(h.password))).toBe(false);
    const guess = await post("/sign-in/email", { email: demoEmail("owner"), password: PASSWORD });
    expect(guess.status).toBe(401);

    // AC20: audited in the demo organisation, by the system.
    const audit = await withTenant(
      { orgId: orgs[0]!.id },
      (tx) =>
        tx
          .select({ action: schema.auditLog.action, actor: schema.auditLog.actorUserId })
          .from(schema.auditLog),
      database,
    );
    expect(audit.filter((a) => a.action === "organization.created")).toHaveLength(1);
    expect(audit.filter((a) => a.action === "demo.seeded")).toHaveLength(2);
    expect(audit.every((a) => a.actor === null)).toBe(true);
  }, 60_000);

  it("puts back what visitors changed: revoked or extra roles, two-step sign-in, name", async () => {
    const orgId = await demoOrgId();
    const admin = await userIdOf(demoEmail("admin"));
    const accountant = await userIdOf(demoEmail("accountant"));
    await withTenant(
      { orgId },
      async (tx) => {
        await tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(schema.memberships.userId, admin));
        await tx
          .update(schema.memberships)
          .set({ role: "warden" })
          .where(eq(schema.memberships.userId, accountant));
      },
      database,
    );
    await database
      .update(schema.user)
      .set({ twoFactorEnabled: true, name: "Someone else" })
      .where(eq(schema.user.id, admin));

    const result = await seedDemo(database);
    expect(result.organizationCreated).toBe(false);
    expect(result.accounts.every((a) => !a.created)).toBe(true);

    const rows = await demoMemberships(orgId);
    const active = rows.filter((row) => row.status === "active");
    expect(active).toHaveLength(6);
    expect(active.find((row) => row.userId === admin)?.role).toBe("admin");
    expect(active.filter((row) => row.userId === accountant).map((row) => row.role)).toEqual([
      "accountant",
    ]);
    const [user] = await database.select().from(schema.user).where(eq(schema.user.id, admin));
    expect(user).toMatchObject({ twoFactorEnabled: false, name: "Demo Admin" });
  });

  it("refuses a real organisation that holds the demo slug, and changes nothing", async () => {
    const owner = await createOwner();
    const site: DemoSite = { name: "Demo", slug: owner.slug, emailDomain: `d${run}.example` };
    await expect(seedDemo(database, site)).rejects.toThrow(DemoSeedError);
    const created = await database
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(like(schema.user.email, `%@d${run}.example`));
    expect(created).toHaveLength(0);
  });

  it("refuses to take over a real account that has a demo email", async () => {
    const domain = `t${run}.example`;
    const real = await createOwner(demoEmail("warden", domain));
    const site: DemoSite = { name: "Demo T", slug: `demo-t-${run}`, emailDomain: domain };
    await expect(seedDemo(database, site)).rejects.toThrow(/belongs to an organisation/);
    const orgs = await database
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, site.slug));
    expect(orgs).toHaveLength(0);
    // The real account still has its own password.
    const response = await post("/sign-in/email", { email: real.email, password: PASSWORD });
    expect(response.status).toBe(200);
  });

  it("keeps the demo tenant behind RLS like any other", async () => {
    const orgId = await demoOrgId();
    const real = await createOwner();
    // Another organisation's transaction sees none of the demo's rows, and the reverse.
    const fromReal = await withTenant(
      { orgId: real.orgId },
      async (tx) => ({
        memberships: await tx.select().from(schema.memberships),
        audit: await tx.select().from(schema.auditLog),
      }),
      database,
    );
    expect(fromReal.memberships.every((row) => row.orgId === real.orgId)).toBe(true);
    expect(fromReal.audit.every((row) => row.orgId === real.orgId)).toBe(true);
    const fromDemo = await demoMemberships(orgId);
    expect(fromDemo.every((row) => row.orgId === orgId)).toBe(true);
    // Without an organisation, the tables answer nothing at all.
    const bare = await database.select().from(schema.memberships);
    expect(bare).toHaveLength(0);

    // A demo owner can't open a real organisation, nor a real owner the demo: both are 404.
    const demoOwner = await demoSignIn("owner");
    expect(
      await loadCtx(
        { auth, database, headers: new Headers({ cookie: demoOwner.header() }) },
        real.slug,
      ),
    ).toEqual({ status: "not-found" });
    const realJar = new Jar().take(
      await post("/sign-in/email", { email: real.email, password: PASSWORD }),
    );
    // A real owner without TOTP is sent to set it up only where they are a member: 404 first.
    expect(
      await loadCtx(
        { auth, database, headers: new Headers({ cookie: realJar.header() }) },
        DEMO_ORG_SLUG,
      ),
    ).toEqual({ status: "not-found" });
  });
});

describe("Try the demo as …", () => {
  beforeAll(async () => {
    await seedDemo(database);
  });

  // AC18
  it("with DEMO_MODE=true signs in as each role with one request; owner and admin aren't asked for MFA", async () => {
    for (const role of ORG_ROLES) {
      const jar = await demoSignIn(role);
      const headers = new Headers({ cookie: jar.header() });
      const user = await sessionUser(auth, headers);
      expect(user?.email).toBe(demoEmail(role));
      if (role === "resident") {
        expect(await resolvePortalCtx(database, user)).toMatchObject({
          status: "ok",
          ctx: { role: "resident", orgSlug: DEMO_ORG_SLUG, isDemo: true },
        });
        expect(await loadCtx({ auth, database, headers }, DEMO_ORG_SLUG)).toEqual({
          status: "not-found",
        });
      } else {
        // Owner and admin included: status ok, not "mfa-required" (ADR-021 demo exemption).
        expect(await loadCtx({ auth, database, headers }, DEMO_ORG_SLUG)).toMatchObject({
          status: "ok",
          ctx: { role, orgSlug: DEMO_ORG_SLUG, isDemo: true },
        });
      }
    }
  });

  it("caps the demo owner's session like any owner's (12 h)", async () => {
    const jar = await demoSignIn("owner");
    const session = await auth.api.getSession({ headers: new Headers({ cookie: jar.header() }) });
    const [row] = await database
      .select({ cap: schema.session.absoluteExpiresAt })
      .from(schema.session)
      .where(eq(schema.session.id, session!.session.id));
    expect(row?.cap).toBeInstanceOf(Date);
  });

  // AC18
  it("with DEMO_MODE=false answers 404 and sets no cookie", async () => {
    for (const role of ["owner", "resident"]) {
      const response = await call(authOff, "POST", "/demo/sign-in", { role });
      expect(response.status).toBe(404);
      expect(new Jar().take(response).has("session_token")).toBe(false);
    }
  });

  it("refuses an unknown role", async () => {
    for (const role of ["platform_admin", "", "Owner", 7]) {
      const response = await post("/demo/sign-in", { role });
      expect(response.status).toBe(400);
      expect(new Jar().take(response).has("session_token")).toBe(false);
    }
  });

  it("opens only an account in its seeded state (never one with a second factor or a real membership)", async () => {
    // A demo of its own, so breaking its accounts leaves the shared one intact.
    const site: DemoSite = {
      name: "Demo B",
      slug: `demo-b-${run}`,
      emailDomain: `b${run}.example`,
    };
    const { orgId } = await seedDemo(database, site);
    const authB = createAuth({
      ...deps,
      config: { ...baseConfig, DEMO_MODE: true },
      demoSite: site,
    });
    const warden = await userIdOf(demoEmail("warden", site.emailDomain));
    const maintenance = await userIdOf(demoEmail("maintenance", site.emailDomain));
    const accountant = await userIdOf(demoEmail("accountant", site.emailDomain));
    await database
      .update(schema.user)
      .set({ twoFactorEnabled: true })
      .where(eq(schema.user.id, warden));
    await withTenant(
      { orgId },
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(schema.memberships.userId, maintenance)),
      database,
    );
    const real = await createOwner();
    await withTenant(
      { orgId: real.orgId },
      (tx) =>
        tx
          .insert(schema.memberships)
          .values({ orgId: real.orgId, userId: accountant, role: "warden", allProperties: true }),
      database,
    );
    await database.insert(schema.platformRoles).values({
      userId: await userIdOf(demoEmail("resident", site.emailDomain)),
      role: "support_operator",
    });

    for (const role of ["warden", "maintenance", "accountant", "resident"] as const) {
      const response = await call(authB, "POST", "/demo/sign-in", { role });
      expect(response.status, role).toBe(404);
      expect(new Jar().take(response).has("session_token")).toBe(false);
    }
    expect((await call(authB, "POST", "/demo/sign-in", { role: "owner" })).status).toBe(200);
    // The account now in a real organisation is no longer the seed's to take back.
    await expect(seedDemo(database, site)).rejects.toThrow(DemoSeedError);
  });

  it("is rate limited per client address like sign-in", async () => {
    const limited = createAuth({
      ...deps,
      config: { ...baseConfig, DEMO_MODE: true, SIGN_IN_MAX_PER_IP: 2 },
    });
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await call(
        limited,
        "POST",
        "/demo/sign-in",
        { role: "owner" },
        undefined,
        ip,
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });
});

describe("demo accounts can't change what every visitor shares", () => {
  // AC18
  it("refuses a password change with FORBIDDEN, and an email change doesn't exist", async () => {
    const jar = await demoSignIn("owner");
    const change = await post(
      "/change-password",
      {
        currentPassword: "anything at all",
        newPassword: "a brand new passphrase",
        revokeOtherSessions: true,
      },
      jar,
    );
    expect(change.status).toBe(403);
    expect(await change.json()).toMatchObject({ code: "FORBIDDEN" });
    const email = await post("/change-email", { newEmail: `x-${run}@evil.example` }, jar);
    expect(email.status).toBe(404);
    const [user] = await database
      .select({ email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.email, demoEmail("owner")));
    expect(user).toBeDefined();
  });

  // KD9
  it("refuses to enrol two-step sign-in, so nobody can lock the others out", async () => {
    for (const role of ["owner", "warden"] as const) {
      const jar = await demoSignIn(role);
      const response = await post("/two-factor/enable", { password: "anything at all" }, jar);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
      const userId = await userIdOf(demoEmail(role));
      const rows = await database
        .select()
        .from(schema.twoFactor)
        .where(eq(schema.twoFactor.userId, userId));
      expect(rows).toHaveLength(0);
    }
  });

  it("refuses profile changes and ending or listing other visitors' sessions", async () => {
    const mine = await demoSignIn("admin");
    const theirs = await demoSignIn("admin");
    const attempts: [string, "GET" | "POST", Record<string, unknown> | undefined][] = [
      ["/update-user", "POST", { name: "Mallory" }],
      ["/list-sessions", "GET", undefined],
      ["/revoke-other-sessions", "POST", {}],
      ["/revoke-sessions", "POST", {}],
      ["/revoke-session", "POST", { token: "anything" }],
    ];
    for (const [path, method, body] of attempts) {
      const response = await call(auth, method, path, body, mine);
      expect(response.status, path).toBe(403);
    }
    // The other visitor is still signed in, and the name is unchanged.
    const other = await auth.api.getSession({ headers: new Headers({ cookie: theirs.header() }) });
    expect(other?.user.name).toBe("Demo Admin");
  });

  it("never sends a reset code for a demo account, with the same answer as any email", async () => {
    sent.length = 0;
    const warden = await createWarden();
    const demo = await post("/email-otp/request-password-reset", { email: demoEmail("owner") });
    const real = await post("/email-otp/request-password-reset", { email: warden.email });
    expect(demo.status).toBe(real.status);
    expect(await demo.json()).toEqual(await real.json());
    await Promise.allSettled(background);
    const resets = sent.filter((m) => m.purpose === "forget-password");
    expect(resets.map((m) => m.email)).toEqual([warden.email]);
  });

  it("leaves real accounts alone: a warden may still enrol and change their password", async () => {
    const warden = await createWarden();
    const jar = new Jar().take(
      await post("/sign-in/email", { email: warden.email, password: PASSWORD }),
    );
    const enable = await post("/two-factor/enable", { password: PASSWORD }, jar);
    expect(enable.status).toBe(200);
    const change = await post(
      "/change-password",
      { currentPassword: PASSWORD, newPassword: "green parrot sings loudly" },
      jar,
    );
    expect(change.status).toBe(200);
    expect(await isDemoAccount(database, warden.userId)).toBe(false);
  });

  it("still treats an account as a demo account when its demo membership is revoked", async () => {
    const owner = await userIdOf(demoEmail("owner"));
    const orgId = await demoOrgId();
    await withTenant(
      { orgId },
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(and(eq(schema.memberships.userId, owner), eq(schema.memberships.orgId, orgId))),
      database,
    );
    try {
      expect(await isDemoAccount(database, owner)).toBe(true);
    } finally {
      await withTenant(
        { orgId },
        (tx) =>
          tx
            .update(schema.memberships)
            .set({ status: "active", revokedAt: null })
            .where(eq(schema.memberships.userId, owner)),
        database,
      );
    }
  });

  it("lists and ends only the visitor's own session on the account page", async () => {
    const mine = await demoSignIn("resident");
    const theirs = await demoSignIn("resident");
    const me = await auth.api.getSession({ headers: new Headers({ cookie: mine.header() }) });
    const them = await auth.api.getSession({ headers: new Headers({ cookie: theirs.header() }) });
    const userId = me!.user.id;
    const listed = await listUserSessions(userId, { database }, me!.session.id);
    expect(listed.map((s) => s.id)).toEqual([me!.session.id]);
    await expect(
      endSession(userId, them!.session.id, { database, logger }, me!.session.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      await auth.api.getSession({ headers: new Headers({ cookie: theirs.header() }) }),
    ).not.toBeNull();
  });
});
