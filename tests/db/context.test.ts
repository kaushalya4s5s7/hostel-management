import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createLogger } from "@/server/logger";
import { createAuth } from "@/server/identity/auth";
import { loadCtx, resolveCtx, resolvePortalCtx, type SessionUser } from "@/server/identity/ctx";
import { landingPath, setActiveMembership, userMemberships } from "@/server/identity/memberships";
import { userHasMfa } from "@/server/identity/mfa";
import { signUpOwner } from "@/server/identity/sign-up";
import { appDatabaseUrl } from "../support/database";

/**
 * getCtx() against the real database as app_rw (identity-and-access-04, AC8): session → user →
 * organisation from the slug → active membership and role → property scope, plus the
 * cross-organisation membership lookup behind the picker and the landing. One connection, so
 * a query on the pool inside a transaction hangs instead of escaping it (retro R10), and every
 * statement can be counted.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 1 });
const statements: string[] = [];
pool.on("connect", (client: PoolClient) => {
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
    const first = args[0];
    const text = typeof first === "string" ? first : (first as { text?: string })?.text;
    if (text) statements.push(text);
    return query(...args);
  };
});
const database = drizzle({ client: pool, schema });

const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-context",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  APP_ENV: "test" as const,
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
const auth = createAuth({
  database,
  config,
  sendCode: async () => {},
  logger: createLogger({ level: "silent" }),
});

const run = randomUUID().slice(0, 8);
const PASSWORD = "blue mango rides daily";
const P1 = randomUUID();

type Org = { orgId: string; slug: string };
let sunrise: Org;
let lotus: Org;
let demo: Org;
let ashaId = "";
let bobId = "";
let ashaInSunrise = "";
let ashaInLotus = "";
let ashaLotusWarden = "";
const multiId = `multi-${run}`;
const residentId = `resident-${run}`;
const nobodyId = `nobody-${run}`;
const demoOwnerId = `demo-owner-${run}`;
let multiWarden = "";
let multiAccountant = "";
let multiNoScope = "";
const wardenResidentId = `warden-resident-${run}`;
let residentInSunrise = "";
let wardenInSunrise = "";
let wardenResidentResident = "";

async function verifiedOwner(label: string) {
  const email = `${label}-${run}@ctx.example`;
  const result = await signUpOwner(
    { name: label, email, password: PASSWORD, orgName: `${label} PG ${run}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return { ...result, email };
}

async function addUser(id: string, emailVerified = true) {
  await database
    .insert(schema.user)
    .values({ id, name: id, email: `${id}@ctx.example`, emailVerified });
}

async function addMembership(
  orgId: string,
  userId: string,
  role: (typeof schema.ORG_ROLE_VALUES)[number],
  scope: "all" | string[] = "all",
): Promise<string> {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .insert(schema.memberships)
        .values({ orgId, userId, role, allProperties: scope === "all" })
        .returning({ id: schema.memberships.id });
      for (const propertyId of scope === "all" ? [] : scope) {
        await tx
          .insert(schema.membershipProperties)
          .values({ orgId, membershipId: row!.id, propertyId });
      }
      return row!.id;
    },
    database,
  );
}

async function revoke(orgId: string, membershipId: string) {
  await withTenant(
    { orgId },
    (tx) =>
      tx
        .update(schema.memberships)
        .set({ status: "revoked", revokedAt: new Date() })
        .where(eq(schema.memberships.id, membershipId)),
    database,
  );
}

async function membershipIdOf(orgId: string, userId: string): Promise<string> {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .where(eq(schema.memberships.userId, userId));
      return row!.id;
    },
    database,
  );
}

function session(userId: string, overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    sessionId: `s-${userId}`,
    userId,
    name: userId,
    email: `${userId}@ctx.example`,
    emailVerified: true,
    // Enrolled: getCtx requires TOTP of owners and admins (AC6, tested in tests/db/mfa.test.ts).
    twoFactorEnabled: true,
    activeMembershipId: null,
    ...overrides,
  };
}

/**
 * Signs in through Better Auth and returns request headers carrying the session cookie. The
 * user then counts as enrolled in TOTP, which getCtx requires of owners and admins (AC6); the
 * password-only sign-in keeps this file about context resolution (the TOTP challenge itself is
 * tested in tests/db/mfa.test.ts).
 */
async function signedIn(email: string): Promise<{ headers: Headers; sessionId: string }> {
  const enrolled = (on: boolean) =>
    database.update(schema.user).set({ twoFactorEnabled: on }).where(eq(schema.user.email, email));
  await enrolled(false);
  const response = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    asResponse: true,
  });
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const headers = new Headers({ cookie });
  await enrolled(true);
  const current = await auth.api.getSession({ headers });
  return { headers, sessionId: current!.session.id };
}

beforeAll(async () => {
  const asha = await verifiedOwner("asha");
  const bob = await verifiedOwner("bob");
  ashaId = asha.userId;
  bobId = bob.userId;
  sunrise = { orgId: asha.orgId, slug: asha.slug };
  lotus = { orgId: bob.orgId, slug: bob.slug };
  ashaInSunrise = await membershipIdOf(sunrise.orgId, ashaId);
  ashaInLotus = await addMembership(lotus.orgId, ashaId, "admin");
  // A second role in Lotus, for the active-role mechanism.
  ashaLotusWarden = await addMembership(lotus.orgId, ashaId, "warden");

  const demoId = randomUUID();
  await database
    .insert(schema.organizations)
    .values({ id: demoId, name: `Demo ${run}`, slug: `demo-${run}`, isDemo: true });
  demo = { orgId: demoId, slug: `demo-${run}` };

  for (const id of [multiId, residentId, nobodyId, demoOwnerId]) await addUser(id);
  // The scope row's foreign key needs a real property.
  await withTenant(
    { orgId: sunrise.orgId },
    (tx) =>
      tx.execute(
        sql`insert into properties (id, org_id, code, name, address, mode)
            values (${P1}, ${sunrise.orgId}, 'CTX-1', 'Context one', 'Somewhere', 'pg')`,
      ),
    database,
  );
  multiWarden = await addMembership(sunrise.orgId, multiId, "warden", [P1]);
  multiAccountant = await addMembership(sunrise.orgId, multiId, "accountant");
  multiNoScope = await addMembership(lotus.orgId, multiId, "maintenance", []);
  residentInSunrise = await addMembership(sunrise.orgId, residentId, "resident", []);
  await addUser(wardenResidentId);
  wardenInSunrise = await addMembership(sunrise.orgId, wardenResidentId, "warden");
  wardenResidentResident = await addMembership(sunrise.orgId, wardenResidentId, "resident", []);
  await addMembership(demo.orgId, demoOwnerId, "owner");
});

afterAll(() => pool.end());

describe("resolveCtx (AC8)", () => {
  // AC8: no session → unauthenticated (pages redirect to /sign-in, actions UNAUTHENTICATED).
  it("without a session is unauthenticated", async () => {
    expect(await resolveCtx(database, null, sunrise.slug)).toEqual({ status: "unauthenticated" });
  });

  // AC3/AC8: an unverified user reaches only /verify-email.
  it("an unverified user is sent to verification, before any membership lookup", async () => {
    statements.length = 0;
    expect(
      await resolveCtx(database, session(ashaId, { emailVerified: false }), sunrise.slug),
    ).toEqual({ status: "unverified" });
    expect(statements).toEqual([]);
  });

  // AC8: user → organisation from the slug → membership → role → property scope.
  it("builds the context for a member", async () => {
    const result = await resolveCtx(database, session(ashaId), sunrise.slug);
    expect(result).toEqual({
      status: "ok",
      ctx: {
        sessionId: `s-${ashaId}`,
        userId: ashaId,
        orgId: sunrise.orgId,
        orgSlug: sunrise.slug,
        orgName: `asha PG ${run}`,
        isDemo: false,
        subscriptionStatus: "trialing",
        subscriptionEndsAt: expect.any(Date),
        subscriptionReadOnlyFrom: expect.any(Date),
        closedAt: null,
        purgeAfter: null,
        membershipId: ashaInSunrise,
        role: "owner",
        propertyScope: "all",
        memberships: [{ membershipId: ashaInSunrise, role: "owner" }],
      },
    });
  });

  // AC8: a non-member slug looks exactly like an unknown one.
  it("an organisation the user isn't a member of is not found, like an unknown slug", async () => {
    const outsider = await resolveCtx(database, session(bobId), sunrise.slug);
    const unknown = await resolveCtx(database, session(bobId), `no-such-org-${run}`);
    const malformed = await resolveCtx(database, session(bobId), "Not A Slug/..");
    expect(outsider).toEqual({ status: "not-found" });
    expect(unknown).toEqual(outsider);
    expect(malformed).toEqual(outsider);
  });

  // AC8 / F14.2: a revoked membership no longer opens the organisation.
  it("a revoked membership is not found", async () => {
    const revokedUser = `revoked-${run}`;
    await addUser(revokedUser);
    const membershipId = await addMembership(sunrise.orgId, revokedUser, "warden");
    expect((await resolveCtx(database, session(revokedUser), sunrise.slug)).status).toBe("ok");
    await revoke(sunrise.orgId, membershipId);
    expect(await resolveCtx(database, session(revokedUser), sunrise.slug)).toEqual({
      status: "not-found",
    });
  });

  // AC9: property scope comes from the membership: all, an explicit list, or none.
  it("loads the property scope of the active membership", async () => {
    const warden = await resolveCtx(database, session(multiId), sunrise.slug);
    expect(warden).toMatchObject({
      status: "ok",
      ctx: { role: "warden", membershipId: multiWarden, propertyScope: [P1] },
    });
    const none = await resolveCtx(database, session(multiId), lotus.slug);
    expect(none).toMatchObject({
      status: "ok",
      ctx: { role: "maintenance", membershipId: multiNoScope, propertyScope: [] },
    });
  });

  // Active role: several roles in one organisation → the session's choice, else the highest.
  it("acts in the session's active membership when it is one of the user's here", async () => {
    const byDefault = await resolveCtx(database, session(multiId), sunrise.slug);
    expect(byDefault).toMatchObject({ ctx: { role: "warden" } });
    if (byDefault.status !== "ok") throw new Error("expected ok");
    expect(byDefault.ctx.memberships).toEqual([
      { membershipId: multiWarden, role: "warden" },
      { membershipId: multiAccountant, role: "accountant" },
    ]);

    const chosen = await resolveCtx(
      database,
      session(multiId, { activeMembershipId: multiAccountant }),
      sunrise.slug,
    );
    expect(chosen).toMatchObject({
      ctx: { role: "accountant", membershipId: multiAccountant, propertyScope: "all" },
    });

    // A membership of another organisation, or someone else's, is ignored.
    for (const other of [multiNoScope, ashaInSunrise, randomUUID()]) {
      const ignored = await resolveCtx(
        database,
        session(multiId, { activeMembershipId: other }),
        sunrise.slug,
      );
      expect(ignored).toMatchObject({ ctx: { role: "warden", membershipId: multiWarden } });
    }
  });
});

// subscriptions part 2 (AC6): a closed organisation admits only its owners, in the same queries.
describe("resolveCtx in a closed organisation (subscriptions part 2, AC6)", () => {
  it("admits the owner with the closure dates, hides the organisation from every other member, and keeps the query count", async () => {
    const owner = await verifiedOwner("closedco");
    const closedOrg = { orgId: owner.orgId, slug: owner.slug };
    const wardenUser = `closed-warden-${run}`;
    await addUser(wardenUser);
    await addMembership(closedOrg.orgId, wardenUser, "warden");
    const queriesOf = async (userId: string, slug: string) => {
      statements.length = 0;
      const result = await resolveCtx(database, session(userId), slug);
      return { result, count: statements.length };
    };
    const open = await queriesOf(owner.userId, closedOrg.slug);
    expect((await queriesOf(wardenUser, closedOrg.slug)).result.status).toBe("ok");

    const closedAt = new Date("2026-12-07T10:00:00Z");
    const purgeAfter = new Date("2027-01-06T10:00:00Z");
    await withTenant(
      closedOrg,
      (tx) =>
        tx
          .update(schema.subscriptions)
          .set({ status: "closed", closedAt, purgeAfter, statusBeforeClosure: "trialing" })
          .where(eq(schema.subscriptions.orgId, closedOrg.orgId)),
      database,
    );
    const closed = await queriesOf(owner.userId, closedOrg.slug);
    expect(closed.result).toMatchObject({
      status: "ok",
      ctx: { role: "owner", subscriptionStatus: "closed", closedAt, purgeAfter },
    });
    expect(closed.count).toBe(open.count);
    expect(await resolveCtx(database, session(wardenUser), closedOrg.slug)).toEqual({
      status: "not-found",
    });
    // An outsider's answer is the same.
    expect(await resolveCtx(database, session(bobId), closedOrg.slug)).toEqual({
      status: "not-found",
    });
  });
});

describe("loadCtx with a Better Auth session (AC8, ≤ 2 indexed queries)", () => {
  // Ticket note: session ⋈ user, then organisation ⋈ membership ⋈ scope; nothing else. The
  // count is of data statements: transaction control (begin/commit) and the set_config that
  // withUser() opens with are excluded, so the full path is 5 round trips (2 queries + begin,
  // set_config, commit).
  it("reads the session and the membership in two data statements (excluding begin/commit and set_config)", async () => {
    const asha = await signedIn(`asha-${run}@ctx.example`);
    statements.length = 0;
    const result = await loadCtx({ auth, database, headers: asha.headers }, sunrise.slug);
    expect(result).toMatchObject({
      status: "ok",
      ctx: { userId: ashaId, sessionId: asha.sessionId },
    });
    const queries = statements.filter(
      (text) => !/^\s*(begin|commit|rollback)\b/i.test(text) && !/set_config/.test(text),
    );
    expect(queries, queries.join("\n---\n")).toHaveLength(2);
    // …and, all told, 5 round trips: begin, set_config, the two queries, commit.
    expect(statements, statements.join("\n---\n")).toHaveLength(5);
  });

  it("without a cookie, or with a deleted session, is unauthenticated", async () => {
    expect(await loadCtx({ auth, database, headers: new Headers() }, sunrise.slug)).toEqual({
      status: "unauthenticated",
    });
    const asha = await signedIn(`asha-${run}@ctx.example`);
    await database.delete(schema.session).where(eq(schema.session.id, asha.sessionId));
    expect(await loadCtx({ auth, database, headers: asha.headers }, sunrise.slug)).toEqual({
      status: "unauthenticated",
    });
  });

  // Active role stored per session: the mechanism ticket 08's switchActiveRole uses.
  it("setActiveMembership stores the choice on the session; getCtx follows it", async () => {
    const asha = await signedIn(`asha-${run}@ctx.example`);
    expect(await loadCtx({ auth, database, headers: asha.headers }, lotus.slug)).toMatchObject({
      ctx: { role: "admin", membershipId: ashaInLotus },
    });

    await setActiveMembership(database, {
      sessionId: asha.sessionId,
      userId: ashaId,
      membershipId: ashaLotusWarden,
    });
    expect(await loadCtx({ auth, database, headers: asha.headers }, lotus.slug)).toMatchObject({
      ctx: { role: "warden", membershipId: ashaLotusWarden },
    });
    // Other sessions of the same user keep their own choice.
    const other = await signedIn(`asha-${run}@ctx.example`);
    expect(await loadCtx({ auth, database, headers: other.headers }, lotus.slug)).toMatchObject({
      ctx: { role: "admin" },
    });
  });

  it("setActiveMembership refuses a membership that isn't the user's and active", async () => {
    const asha = await signedIn(`asha-${run}@ctx.example`);
    const attempt = (membershipId: string) =>
      setActiveMembership(database, { sessionId: asha.sessionId, userId: ashaId, membershipId });
    for (const foreign of [multiWarden, randomUUID()]) {
      await expect(attempt(foreign)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const revokedRole = await addMembership(sunrise.orgId, ashaId, "accountant");
    await revoke(sunrise.orgId, revokedRole);
    await expect(attempt(revokedRole)).rejects.toBeInstanceOf(AppError);
    // Someone else's session can't be changed through it either.
    const bob = await signedIn(`bob-${run}@ctx.example`);
    await expect(
      setActiveMembership(database, {
        sessionId: bob.sessionId,
        userId: ashaId,
        membershipId: ashaInSunrise,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the user's memberships across organisations and the landing", () => {
  // Landing after sign-in: one organisation → it; several → picker; resident-only → portal.
  it("lists the user's active memberships in every organisation", async () => {
    const asha = await userMemberships(database, ashaId);
    expect(asha.map((m) => [m.orgSlug, m.role]).sort()).toEqual(
      [
        [sunrise.slug, "owner"],
        [lotus.slug, "admin"],
        [lotus.slug, "warden"],
      ].sort(),
    );
    expect(await userMemberships(database, nobodyId)).toEqual([]);
  });

  it("lands each kind of user in the right place", async () => {
    const landing = async (userId: string) => landingPath(await userMemberships(database, userId));
    expect(await landing(bobId)).toBe(`/o/${lotus.slug}`);
    expect(await landing(ashaId)).toBe("/orgs");
    expect(await landing(residentId)).toBe("/portal");
    expect(await landing(nobodyId)).toBe("/orgs");
  });
});

describe("userHasMfa counts organisation roles that require MFA (ADR-004, A8)", () => {
  // Ticket 02 note: reset by an owner/admin without TOTP may use 8+ characters.
  it("an owner or admin of a real organisation counts; others and demo roles don't", async () => {
    expect(await userHasMfa(database, ashaId)).toBe(true);
    expect(await userHasMfa(database, multiId)).toBe(false);
    expect(await userHasMfa(database, residentId)).toBe(false);
    expect(await userHasMfa(database, demoOwnerId)).toBe(false);
    expect(await userHasMfa(database, nobodyId)).toBe(false);
    await database.execute(
      sql`insert into platform_roles (user_id, role) values (${nobodyId}, 'support_operator')`,
    );
    expect(await userHasMfa(database, nobodyId)).toBe(true);
  });
});

describe("staff and resident contexts (AC16)", () => {
  // AC16: residents work under /portal; /o/<slug> is a 404 for them, like any non-member.
  it("a resident-only member of the organisation is not found under /o/<slug>", async () => {
    expect(await resolveCtx(database, session(residentId), sunrise.slug)).toEqual({
      status: "not-found",
    });
  });

  // AC16: the staff context never acts as resident, even when the session chose that role.
  it("a member who is also a resident gets the staff role only", async () => {
    for (const active of [null, wardenResidentResident]) {
      const result = await resolveCtx(
        database,
        session(wardenResidentId, { activeMembershipId: active }),
        sunrise.slug,
      );
      expect(result).toMatchObject({
        status: "ok",
        ctx: {
          role: "warden",
          membershipId: wardenInSunrise,
          memberships: [{ membershipId: wardenInSunrise, role: "warden" }],
        },
      });
    }
  });

  // AC16: the portal's context: the organisation comes from the resident membership.
  it("resolvePortalCtx gives a resident their organisation and resident role", async () => {
    statements.length = 0;
    const result = await resolvePortalCtx(database, session(residentId));
    expect(result).toEqual({
      status: "ok",
      ctx: {
        sessionId: `s-${residentId}`,
        userId: residentId,
        orgId: sunrise.orgId,
        orgSlug: sunrise.slug,
        orgName: `asha PG ${run}`,
        isDemo: false,
        subscriptionStatus: "trialing",
        subscriptionEndsAt: expect.any(Date),
        subscriptionReadOnlyFrom: expect.any(Date),
        closedAt: null,
        purgeAfter: null,
        membershipId: residentInSunrise,
        role: "resident",
        propertyScope: [],
        memberships: [{ membershipId: residentInSunrise, role: "resident" }],
        // resident-portal-01: the access phase (no resident record is linked here).
        portalAccess: "current",
      },
    });
    const queries = statements.filter(
      (text) => !/^\s*(begin|commit|rollback)\b/i.test(text) && !/set_config/.test(text),
    );
    // The membership read, plus the one tenant read of the resident's phase (ADR-029).
    expect(queries).toHaveLength(2);

    const both = await resolvePortalCtx(database, session(wardenResidentId));
    expect(both).toMatchObject({ ctx: { role: "resident", membershipId: wardenResidentResident } });
  });

  // AC16: staff without a resident membership have no portal; the usual redirects otherwise.
  it("resolvePortalCtx is not found for staff, and needs a verified session", async () => {
    expect(await resolvePortalCtx(database, session(bobId))).toEqual({ status: "not-found" });
    expect(await resolvePortalCtx(database, null)).toEqual({ status: "unauthenticated" });
    expect(await resolvePortalCtx(database, session(residentId, { emailVerified: false }))).toEqual(
      { status: "unverified" },
    );
  });
});
