import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { fakeClock } from "@/server/adapters/clock";
import { AppError } from "@/server/errors";
import { createAuth } from "@/server/identity/auth";
import { loadCtx, resolveCtx, type Ctx } from "@/server/identity/ctx";
import { listStaff } from "@/server/identity/invitations";
import {
  changeMemberRole,
  revokeMember,
  switchActiveRole,
  type MemberDeps,
} from "@/server/identity/members";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { appDatabaseUrl } from "../support/database";

/**
 * Member management against the real database as app_rw (identity-and-access-08): change role
 * and revoke (AC12, incl. the last owner under real concurrency and revocation ending every
 * session over HTTP), switch the active role (AC13), isolation (AC15) and audit rows (AC20).
 * The pool has several connections so that concurrent changes really race.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const database = drizzle({ client: pool, schema });

const ORIGIN = "http://127.0.0.1:3000";
const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-members",
  BETTER_AUTH_URL: ORIGIN,
  APP_ENV: "test" as const,
  OTP_VALID_MINUTES: 10,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 1000,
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
const HOUR = 60 * 60 * 1000;
const clock = fakeClock("2026-12-07T10:00:00Z");

const logLines: Record<string, unknown>[] = [];
const logger = createLogger({
  level: "info",
  destination: new Writable({
    write(chunk, _encoding, done) {
      logLines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      done();
    },
  }),
});
const INVITATION_LIMITS = {
  INVITATION_VALID_DAYS: 7,
  INVITE_ACCEPT_MAX_ATTEMPTS: 10,
  INVITE_ACCEPT_WINDOW_MINUTES: 15,
  PRIVILEGED_SESSION_HOURS: 12,
};
const deps: MemberDeps = { database, clock, logger, limits: { PRIVILEGED_SESSION_HOURS: 12 } };

type Role = Ctx["role"];
type Org = { orgId: string; slug: string; ownerId: string };

let counter = 0;
const next = () => ++counter;

/** A verified owner of a new organisation (signUpOwner). */
async function newOrg(label: string): Promise<Org> {
  const email = `${label}-${run}-${next()}@members.example`;
  const result = await signUpOwner(
    { name: label, email, password: PASSWORD, orgName: `${label} PG ${run} ${next()}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return { orgId: result.orgId, slug: result.slug, ownerId: result.userId };
}

/** A verified person with a password and no membership anywhere (so no privileged cap). */
async function newPerson(label: string): Promise<{ id: string; email: string }> {
  const id = `${label}-${run}-${next()}`;
  const email = `${id}@members.example`;
  const context = await auth.$context;
  await database.insert(schema.user).values({ id, name: label, email, emailVerified: true });
  await database.insert(schema.account).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: await context.password.hash(PASSWORD),
  });
  return { id, email };
}

async function addMembership(orgId: string, userId: string, role: Role): Promise<string> {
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

async function membershipOf(orgId: string, membershipId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.memberships)
        .where(eq(schema.memberships.id, membershipId));
      return row;
    },
    database,
  );
}

async function ownerMembership(org: Org): Promise<string> {
  return withTenant(
    { orgId: org.orgId },
    async (tx) => {
      const [row] = await tx
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .where(
          and(eq(schema.memberships.orgId, org.orgId), eq(schema.memberships.userId, org.ownerId)),
        );
      return row!.id;
    },
    database,
  );
}

async function activeOwners(orgId: string): Promise<number> {
  return withTenant(
    { orgId },
    async (tx) => {
      const { rows } = await tx.execute<{ n: string }>(
        sql`select count(*) as n from memberships
             where org_id = ${orgId} and role = 'owner' and status = 'active'`,
      );
      return Number(rows[0]!.n);
    },
    database,
  );
}

/** The context of `userId` in `slug`, as getCtx would build it (no session needed). */
async function ctxOf(userId: string, slug: string): Promise<Ctx> {
  const result = await resolveCtx(
    database,
    {
      sessionId: `s-${userId}`,
      userId,
      name: userId,
      email: `${userId}@session.example`,
      emailVerified: true,
      // Enrolled, so an owner/admin context resolves (MFA enforcement: mfa.test.ts).
      twoFactorEnabled: true,
      activeMembershipId: null,
    },
    slug,
  );
  if (result.status !== "ok") throw new Error(`no ctx for ${userId} in ${slug}`);
  return result.ctx;
}

/** Signs in over HTTP (Better Auth's handler) and returns the session cookie header. */
async function signIn(email: string): Promise<string> {
  const response = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-hm-client-ip": `198.18.${next() % 250}.${next() % 250}`,
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

/** What the app sees for a cookie: Better Auth's own `/get-session` over HTTP. */
async function sessionOverHttp(cookie: string): Promise<{ user: { id: string } } | null> {
  const response = await auth.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, origin: ORIGIN } }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { user: { id: string } } | null;
}

async function sessionRows(userId: string) {
  return database
    .select({
      id: schema.session.id,
      createdAt: schema.session.createdAt,
      cap: schema.session.absoluteExpiresAt,
    })
    .from(schema.session)
    .where(eq(schema.session.userId, userId));
}

async function auditRows(orgId: string, entityId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const { rows } = await tx.execute<{
        action: string;
        actor_user_id: string | null;
        actor_role: string | null;
        entity_type: string;
        reason: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>(sql`select action, actor_user_id, actor_role, entity_type, reason, before, after
               from audit_log where entity_id = ${entityId} order by id`);
      return rows;
    },
    database,
  );
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    if (error instanceof ZodError) return "VALIDATION_FAILED";
    throw error;
  }
  return "OK";
}

let sunrise: Org;
let lotus: Org;
let adminId = "";
const ids: Record<string, string> = {};

beforeAll(async () => {
  sunrise = await newOrg("sunrise");
  lotus = await newOrg("lotus");
  adminId = (await newPerson("admin")).id;
  await addMembership(sunrise.orgId, adminId, "admin");
  for (const role of ["warden", "accountant", "maintenance"] as const) {
    ids[role] = (await newPerson(role)).id;
    await addMembership(sunrise.orgId, ids[role]!, role);
  }
});

afterAll(async () => {
  await pool.end();
});

describe("changeMemberRole (AC12)", () => {
  // AC12 + AC20: the role changes and one audit row records before and after.
  it("lets an owner change a member's role, audited in the same transaction", async () => {
    const person = await newPerson("changed");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    await changeMemberRole(owner, { membershipId, role: "accountant" }, deps);
    expect((await membershipOf(sunrise.orgId, membershipId))!.role).toBe("accountant");
    const rows = await auditRows(sunrise.orgId, membershipId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "membership.role_changed",
      actor_user_id: sunrise.ownerId,
      actor_role: "owner",
      entity_type: "membership",
      before: { role: "warden" },
      after: { role: "accountant" },
    });
  });

  // AC12: an admin can't act on an owner.
  it("refuses an admin changing or revoking an owner with FORBIDDEN", async () => {
    const owner = await ownerMembership(sunrise);
    const admin = await ctxOf(adminId, sunrise.slug);
    expect(
      await codeOf(changeMemberRole(admin, { membershipId: owner, role: "warden" }, deps)),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(revokeMember(admin, { membershipId: owner, reason: "Testing" }, deps)),
    ).toBe("FORBIDDEN");
    expect(await membershipOf(sunrise.orgId, owner)).toMatchObject({
      role: "owner",
      status: "active",
    });
    expect(await auditRows(sunrise.orgId, owner)).toHaveLength(0);
  });

  // AC12 (doc 03: can't grant above one's own role).
  it("refuses a role above the caller's own with ROLE_NOT_ASSIGNABLE, and resident always", async () => {
    const person = await newPerson("ceiling");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    const admin = await ctxOf(adminId, sunrise.slug);
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    expect(await codeOf(changeMemberRole(admin, { membershipId, role: "owner" }, deps))).toBe(
      "ROLE_NOT_ASSIGNABLE",
    );
    expect(await codeOf(changeMemberRole(owner, { membershipId, role: "resident" }, deps))).toBe(
      "ROLE_NOT_ASSIGNABLE",
    );
    expect(await codeOf(changeMemberRole(admin, { membershipId, role: "admin" }, deps))).toBe("OK");
    expect((await membershipOf(sunrise.orgId, membershipId))!.role).toBe("admin");
  });

  // AC12: only staff.manage.
  it("refuses warden, accountant and maintenance with FORBIDDEN", async () => {
    const person = await newPerson("target");
    const membershipId = await addMembership(sunrise.orgId, person.id, "maintenance");
    for (const role of ["warden", "accountant", "maintenance"] as const) {
      const ctx = await ctxOf(ids[role]!, sunrise.slug);
      expect(await codeOf(changeMemberRole(ctx, { membershipId, role: "warden" }, deps))).toBe(
        "FORBIDDEN",
      );
      expect(await codeOf(revokeMember(ctx, { membershipId, reason: "No" }, deps))).toBe(
        "FORBIDDEN",
      );
    }
    expect(await membershipOf(sunrise.orgId, membershipId)).toMatchObject({
      role: "maintenance",
      status: "active",
    });
  });

  // AC12: an organisation always keeps an active owner.
  it("refuses demoting or revoking the last active owner with LAST_OWNER", async () => {
    const org = await newOrg("solo");
    const owner = await ctxOf(org.ownerId, org.slug);
    const membershipId = await ownerMembership(org);
    expect(await codeOf(changeMemberRole(owner, { membershipId, role: "admin" }, deps))).toBe(
      "LAST_OWNER",
    );
    expect(await codeOf(revokeMember(owner, { membershipId, reason: "Leaving" }, deps))).toBe(
      "LAST_OWNER",
    );
    expect(await activeOwners(org.orgId)).toBe(1);

    // With a second owner, one may step down; then the other is the last.
    const second = await newPerson("second-owner");
    const secondMembership = await addMembership(org.orgId, second.id, "owner");
    expect(await codeOf(changeMemberRole(owner, { membershipId, role: "admin" }, deps))).toBe("OK");
    const secondCtx = await ctxOf(second.id, org.slug);
    expect(
      await codeOf(
        revokeMember(secondCtx, { membershipId: secondMembership, reason: "Bye" }, deps),
      ),
    ).toBe("LAST_OWNER");
    expect(await activeOwners(org.orgId)).toBe(1);
  });

  // Edge case "Race on the last two owners demoting each other": serialised, ≥ 1 owner remains.
  it("keeps an owner when owners demote and revoke each other at the same moment", async () => {
    for (let round = 0; round < 4; round += 1) {
      const org = await newOrg("race");
      const others = [await newPerson("race-b"), await newPerson("race-c")];
      const owners = [
        { userId: org.ownerId, membershipId: await ownerMembership(org) },
        ...(await Promise.all(
          others.map(async (p) => ({
            userId: p.id,
            membershipId: await addMembership(org.orgId, p.id, "owner"),
          })),
        )),
      ];
      const ctxs = await Promise.all(owners.map((o) => ctxOf(o.userId, org.slug)));
      // Every owner acts on every other owner at once: demote on even rounds, revoke on odd.
      const attempts = ctxs.flatMap((ctx, i) =>
        owners
          .filter((_, j) => j !== i)
          .map((target) =>
            codeOf(
              round % 2 === 0
                ? changeMemberRole(ctx, { membershipId: target.membershipId, role: "admin" }, deps)
                : revokeMember(ctx, { membershipId: target.membershipId, reason: "Race" }, deps),
            ),
          ),
      );
      const results = await Promise.all(attempts);
      for (const result of results)
        expect(["OK", "LAST_OWNER", "FORBIDDEN", "NOT_FOUND"]).toContain(result);
      expect(await activeOwners(org.orgId)).toBe(1);
    }
  });

  it("answers ALREADY_MEMBER when the person already holds the new role here", async () => {
    const person = await newPerson("double");
    const warden = await addMembership(sunrise.orgId, person.id, "warden");
    await addMembership(sunrise.orgId, person.id, "accountant");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    expect(
      await codeOf(changeMemberRole(owner, { membershipId: warden, role: "accountant" }, deps)),
    ).toBe("ALREADY_MEMBER");
    expect((await membershipOf(sunrise.orgId, warden))!.role).toBe("warden");
  });

  // Doc 02 §2.8, KD6: a promotion to owner or admin caps that user's sessions like a privileged
  // sign-in; a session already past 12 hours ends on its next request.
  it("caps the promoted user's sessions at 12 hours from their creation", async () => {
    const person = await newPerson("promoted");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    const fresh = await signIn(person.email);
    const old = await signIn(person.email);
    expect((await sessionRows(person.id)).map((s) => s.cap)).toEqual([null, null]);
    // One session was created 13 hours ago (a warden's session slides, so it is still valid).
    const oldSession = await auth.api.getSession({ headers: new Headers({ cookie: old }) });
    await database
      .update(schema.session)
      .set({ createdAt: new Date(Date.now() - 13 * HOUR) })
      .where(eq(schema.session.id, oldSession!.session.id));
    expect(await sessionOverHttp(old)).not.toBeNull();

    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    await changeMemberRole(owner, { membershipId, role: "admin" }, deps);
    for (const row of await sessionRows(person.id)) {
      expect(row.cap!.getTime()).toBe(row.createdAt.getTime() + 12 * HOUR);
    }
    expect((await sessionOverHttp(fresh))?.user.id).toBe(person.id);
    expect(await sessionOverHttp(old)).toBeNull();
  });

  // AC15: another organisation's membership is NOT_FOUND and stays unchanged.
  it("treats another organisation's, an unknown or a malformed id as NOT_FOUND", async () => {
    const person = await newPerson("foreign");
    const foreign = await addMembership(lotus.orgId, person.id, "warden");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    for (const membershipId of [foreign, randomUUID(), "not-a-uuid"]) {
      expect(
        await codeOf(changeMemberRole(owner, { membershipId, role: "accountant" }, deps)),
      ).toBe("NOT_FOUND");
      expect(await codeOf(revokeMember(owner, { membershipId, reason: "No" }, deps))).toBe(
        "NOT_FOUND",
      );
    }
    expect(await membershipOf(lotus.orgId, foreign)).toMatchObject({
      role: "warden",
      status: "active",
    });
  });

  it("treats a revoked or a resident membership as NOT_FOUND", async () => {
    const person = await newPerson("gone");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    const resident = await addMembership(sunrise.orgId, person.id, "resident");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    await revokeMember(owner, { membershipId, reason: "Left" }, deps);
    expect(await codeOf(changeMemberRole(owner, { membershipId, role: "accountant" }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(revokeMember(owner, { membershipId, reason: "Again" }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(changeMemberRole(owner, { membershipId: resident, role: "warden" }, deps)),
    ).toBe("NOT_FOUND");
  });
});

describe("revokeMember (AC12)", () => {
  // AC12: a reason is required.
  it("requires a reason", async () => {
    const person = await newPerson("reasonless");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    for (const reason of ["", "   "]) {
      expect(await codeOf(revokeMember(owner, { membershipId, reason }, deps))).toBe(
        "VALIDATION_FAILED",
      );
    }
    expect(await codeOf(revokeMember(owner, { membershipId } as never, deps))).toBe(
      "VALIDATION_FAILED",
    );
    expect((await membershipOf(sunrise.orgId, membershipId))!.status).toBe("active");
  });

  // AC12 + ADR-021: revoked, every session deleted, the old cookie is signed out over HTTP;
  // AC20: one audit row with the reason; logged as auth.session_revoked.
  it("marks the membership revoked and ends every session of that user", async () => {
    const person = await newPerson("revoked");
    const membershipId = await addMembership(sunrise.orgId, person.id, "warden");
    // Their membership elsewhere keeps working after they sign in again.
    await addMembership(lotus.orgId, person.id, "accountant");
    const phone = await signIn(person.email);
    const laptop = await signIn(person.email);
    expect((await sessionOverHttp(phone))?.user.id).toBe(person.id);
    expect(
      await loadCtx({ auth, database, headers: new Headers({ cookie: laptop }) }, sunrise.slug),
    ).toMatchObject({ status: "ok" });

    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const before = logLines.length;
    const result = await revokeMember(owner, { membershipId, reason: "  Left the job  " }, deps);
    expect(result).toEqual({ sessionsEnded: 2 });

    expect(await membershipOf(sunrise.orgId, membershipId)).toMatchObject({
      status: "revoked",
      revokedAt: clock.now(),
    });
    expect(await sessionRows(person.id)).toEqual([]);
    expect(await sessionOverHttp(phone)).toBeNull();
    expect(await sessionOverHttp(laptop)).toBeNull();
    for (const slug of [sunrise.slug, lotus.slug]) {
      expect(
        await loadCtx({ auth, database, headers: new Headers({ cookie: laptop }) }, slug),
      ).toEqual({ status: "unauthenticated" });
    }

    const rows = await auditRows(sunrise.orgId, membershipId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "membership.revoked",
      actor_user_id: sunrise.ownerId,
      actor_role: "owner",
      entity_type: "membership",
      reason: "Left the job",
      before: { role: "warden", status: "active" },
    });

    const logged = logLines.slice(before).filter((l) => l.reason === "auth.session_revoked");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ userId: person.id, sessionsEnded: 2 });
    expect(JSON.stringify(logged[0])).not.toContain(person.email);

    // Signing in again: the other organisation works, this one is gone.
    const again = new Headers({ cookie: await signIn(person.email) });
    expect(await loadCtx({ auth, database, headers: again }, lotus.slug)).toMatchObject({
      status: "ok",
      ctx: { role: "accountant" },
    });
    expect(await loadCtx({ auth, database, headers: again }, sunrise.slug)).toEqual({
      status: "not-found",
    });

    // Revoked members stay listed as revoked.
    const staff = await listStaff(owner, { database, limits: INVITATION_LIMITS });
    expect(staff.members.find((m) => m.membershipId === membershipId)?.status).toBe("revoked");
  });

  it("lets an admin revoke an admin and below", async () => {
    const person = await newPerson("peer-admin");
    const membershipId = await addMembership(sunrise.orgId, person.id, "admin");
    const admin = await ctxOf(adminId, sunrise.slug);
    expect(await codeOf(revokeMember(admin, { membershipId, reason: "Moved on" }, deps))).toBe(
      "OK",
    );
    expect((await membershipOf(sunrise.orgId, membershipId))!.status).toBe("revoked");
  });
});

describe("switchActiveRole (AC13)", () => {
  // AC13: the session's later requests act in the chosen role; audited.
  it("changes the active role for that session's next requests", async () => {
    const person = await newPerson("switcher");
    await addMembership(sunrise.orgId, person.id, "warden");
    const accountant = await addMembership(sunrise.orgId, person.id, "accountant");
    const headers = new Headers({ cookie: await signIn(person.email) });
    const other = new Headers({ cookie: await signIn(person.email) });
    const first = await loadCtx({ auth, database, headers }, sunrise.slug);
    if (first.status !== "ok") throw new Error("no ctx");
    expect(first.ctx.role).toBe("warden");

    expect(await switchActiveRole(first.ctx, { membershipId: accountant }, deps)).toEqual({
      role: "accountant",
    });
    expect(await loadCtx({ auth, database, headers }, sunrise.slug)).toMatchObject({
      ctx: { role: "accountant", membershipId: accountant },
    });
    // The user's other session keeps its own role.
    expect(await loadCtx({ auth, database, headers: other }, sunrise.slug)).toMatchObject({
      ctx: { role: "warden" },
    });

    const rows = await auditRows(sunrise.orgId, accountant);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "membership.role_switched",
      actor_user_id: person.id,
      entity_type: "membership",
      before: { role: "warden" },
      after: { role: "accountant" },
    });
  });

  // AC13 + AC15: only the user's own active staff memberships in this organisation.
  it("answers NOT_FOUND for a membership that isn't the user's own here", async () => {
    const person = await newPerson("not-mine");
    await addMembership(sunrise.orgId, person.id, "warden");
    const elsewhere = await addMembership(lotus.orgId, person.id, "accountant");
    const revoked = await addMembership(sunrise.orgId, person.id, "maintenance");
    const resident = await addMembership(sunrise.orgId, person.id, "resident");
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    await revokeMember(owner, { membershipId: revoked, reason: "Done" }, deps);

    const headers = new Headers({ cookie: await signIn(person.email) });
    const result = await loadCtx({ auth, database, headers }, sunrise.slug);
    if (result.status !== "ok") throw new Error("no ctx");
    const someoneElses = await ownerMembership(sunrise);
    for (const membershipId of [someoneElses, elsewhere, revoked, resident, randomUUID(), "x"]) {
      expect(await codeOf(switchActiveRole(result.ctx, { membershipId }, deps))).toBe("NOT_FOUND");
    }
    expect(await loadCtx({ auth, database, headers }, sunrise.slug)).toMatchObject({
      ctx: { role: "warden" },
    });
  });
});
