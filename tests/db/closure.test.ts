import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { AppError } from "@/server/errors";
import { requestOrgExport } from "@/server/export/service";
import { resolveCtx, resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import { ctxOrThrow } from "@/server/identity/get-ctx";
import { landingPath, userMemberships } from "@/server/identity/memberships";
import { createLogger } from "@/server/logger";
import { changePlan, extendTrial, recordRenewal, setSubscriptionStatus } from "@/server/platform";
import { getOwnResident, updateOwnProfile } from "@/server/residents/onboarding";
import { listProperties } from "@/server/inventory/properties";
import { grantSupportAccess } from "@/server/support";
import { reopenOrganisation, requestClosure } from "@/server/subscriptions";
import { ClosedNotice } from "@/components/subscriptions/closed-notice";
import { adminDatabaseUrl } from "../support/database";
import {
  codeOf,
  ctxOf,
  database,
  deps,
  newOrg,
  newStaff,
  pool,
  setSubscription,
  type Org,
} from "../support/inventory";
import { letters } from "../support/org-data";
import { residentDeps, seedWriteFixtures, writeActions } from "../support/write-actions";

/**
 * Account closure and reopening against the real database (subscriptions-part-2-03): AC5
 * (closing), AC6 (what a closed organisation is to each person) and AC7 (reopening).
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/server/identity", async () => {
  const { AppError } = await import("@/server/errors");
  const { resolveCtx, resolvePortalCtx } = await import("@/server/identity/ctx");
  const { database } = await import("../support/inventory");
  return {
    getCtx: async (slug: string) => {
      const userId = state.userId;
      const result = await resolveCtx(
        database,
        userId
          ? {
              sessionId: `s-${userId}`,
              userId,
              name: userId,
              email: `${userId}@session.example`,
              emailVerified: true,
              twoFactorEnabled: true,
              activeMembershipId: null,
            }
          : null,
        slug,
      );
      if (result.status === "ok") return result.ctx;
      throw new AppError(
        result.status === "unauthenticated" ? "UNAUTHENTICATED" : "NOT_FOUND",
        "We couldn't find that.",
      );
    },
    // resident-portal-03: the document route falls back to the portal context for a resident;
    // staff without a resident membership have none.
    getPortalRouteCtx: async () => {
      const userId = state.userId;
      const result = await resolvePortalCtx(
        database,
        userId
          ? {
              sessionId: `s-${userId}`,
              userId,
              name: userId,
              email: `${userId}@session.example`,
              emailVerified: true,
              twoFactorEnabled: true,
              activeMembershipId: null,
            }
          : null,
      );
      if (result.status === "ok") return result.ctx;
      throw new AppError("NOT_FOUND", "We couldn't find that.");
    },
  };
});
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const admin = new Client({ connectionString: adminDatabaseUrl() });
const DAY = 86_400_000;
const T0 = "2026-12-07T10:00:00Z";
const grace = 7;

beforeAll(() => admin.connect());
afterAll(async () => {
  await admin.end();
  await pool.end();
});

const session = (userId: string) => ({
  sessionId: `s-${userId}`,
  userId,
  name: userId,
  email: `${userId}@session.example`,
  emailVerified: true,
  twoFactorEnabled: true,
  activeMembershipId: null,
});

function closureDeps(clock = fakeClock(T0)) {
  return { database, clock, limits: { CLOSURE_RETENTION_DAYS: 30 } };
}

async function subscriptionOf(orgId: string) {
  const { rows } = await admin.query<{
    status: string;
    status_before_closure: string | null;
    closed_at: Date | null;
    purge_after: Date | null;
    closed_by: string | null;
  }>(`select * from subscriptions where org_id = $1`, [orgId]);
  return rows[0]!;
}

async function auditRows(orgId: string, action: string) {
  const { rows } = await admin.query<{
    entity_id: string;
    reason: string | null;
    after: Record<string, unknown>;
  }>(
    `select entity_id, reason, after from audit_log where org_id = $1 and action = $2 order by id`,
    [orgId, action],
  );
  return rows;
}

async function pendingInvitation(org: Org, email = `late-${letters(6)}@invited.example`) {
  await admin.query(
    `insert into invitations (org_id, email, role, token_hash, invited_by, expires_at)
     values ($1, $2, 'warden', $3, $4, now() + interval '3 days')`,
    [org.orgId, email, `hash-${letters(20)}`, org.ownerId],
  );
}

async function operatorWithGrant(org: Org) {
  const operatorId = `operator-${letters(8)}`;
  await admin.query(
    `insert into "user" (id, name, email, email_verified, two_factor_enabled)
     values ($1, $1, $2, true, true)`,
    [operatorId, `${operatorId}@platform.example`],
  );
  await admin.query(`insert into platform_roles (user_id, role) values ($1, 'support_operator')`, [
    operatorId,
  ]);
  await grantSupportAccess(
    org.ownerCtx,
    { email: `${operatorId}@platform.example`, hours: 48, reason: "Check" },
    { database, limits: { SUPPORT_ACCESS_MAX_HOURS: 72 } },
  );
  return operatorId;
}

describe("requestClosure (AC5)", () => {
  // AC5
  it("closes the organisation: status, dates, grants, invitations and one audit row", async () => {
    const org = await newOrg("close-ok");
    const operatorId = await operatorWithGrant(org);
    await pendingInvitation(org);
    await pendingInvitation(org);
    const clock = fakeClock(T0);
    const before = await subscriptionOf(org.orgId);
    const result = await requestClosure(
      org.ownerCtx,
      { confirmSlug: org.slug, reason: "  Selling the building  " },
      closureDeps(clock),
    );
    const row = await subscriptionOf(org.orgId);
    expect(row.status).toBe("closed");
    expect(row.status_before_closure).toBe(before.status);
    expect(row.closed_at?.toISOString()).toBe("2026-12-07T10:00:00.000Z");
    expect(row.purge_after?.toISOString()).toBe("2027-01-06T10:00:00.000Z");
    expect(row.closed_by).toBe(org.ownerId);
    expect(result.purgeAfter.toISOString()).toBe("2027-01-06T10:00:00.000Z");

    const { rows: grants } = await admin.query(
      `select revoked_at from support_access_grants where org_id = $1 and operator_user_id = $2`,
      [org.orgId, operatorId],
    );
    expect(grants[0].revoked_at).not.toBeNull();
    const { rows: pending } = await admin.query(
      `select 1 from invitations where org_id = $1 and accepted_at is null and revoked_at is null`,
      [org.orgId],
    );
    expect(pending).toHaveLength(0);

    const audit = await auditRows(org.orgId, "org.closed");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entity_id: org.orgId,
      reason: "Selling the building",
      after: { status: "closed", revokedGrants: 1, revokedInvitations: 2 },
    });
    expect(audit[0]!.after.purgeAfter).toBe("2027-01-06T10:00:00.000Z");
  });

  // AC5
  it.each([
    ["trialing", { status: "trialing" as const, trialEndsAt: new Date(Date.now() + 5 * DAY) }],
    ["active", { status: "active" as const, currentPeriodEnd: new Date(Date.now() + 30 * DAY) }],
    ["grace", { status: "trialing" as const, trialEndsAt: new Date(Date.now() - 3 * DAY) }],
    ["read_only", { status: "read_only" as const }],
  ])("works from %s and remembers the stored status", async (label, values) => {
    const org = await newOrg(`close-${label}`);
    await setSubscription(org, values);
    const ctx = await ctxOf(org.ownerId, org.slug);
    await requestClosure(ctx, { confirmSlug: org.slug }, closureDeps());
    const row = await subscriptionOf(org.orgId);
    expect(row.status).toBe("closed");
    expect(row.status_before_closure).toBe(values.status);
  });

  // AC5
  it("refuses a wrong slug with VALIDATION_FAILED on that field, and changes nothing", async () => {
    const org = await newOrg("close-slug");
    const before = await subscriptionOf(org.orgId);
    const error = await requestClosure(
      org.ownerCtx,
      { confirmSlug: `${org.slug}x` },
      closureDeps(),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("VALIDATION_FAILED");
    expect(Object.keys((error as AppError).fieldErrors ?? {})).toEqual(["confirmSlug"]);
    expect(await subscriptionOf(org.orgId)).toEqual(before);
    expect(await auditRows(org.orgId, "org.closed")).toHaveLength(0);
    // A reason of more than 500 characters is a validation error too.
    const long = await requestClosure(
      org.ownerCtx,
      { confirmSlug: org.slug, reason: "x".repeat(501) },
      closureDeps(),
    ).catch((e: unknown) => e);
    expect(((long as Error) ?? new Error()).constructor.name).toMatch(/ZodError|AppError/);
    expect((await subscriptionOf(org.orgId)).status).not.toBe("closed");
  });

  // AC5
  it.each(["admin", "warden", "accountant", "maintenance"] as const)(
    "refuses a %s with FORBIDDEN",
    async (role) => {
      const org = await newOrg(`close-${role}`);
      const member = await newStaff(org, role);
      expect(
        await codeOf(requestClosure(member.ctx, { confirmSlug: org.slug }, closureDeps())),
      ).toBe("FORBIDDEN");
      expect((await subscriptionOf(org.orgId)).status).not.toBe("closed");
    },
  );

  // AC5
  it("refuses a support context and the demo organisation with FORBIDDEN", async () => {
    const org = await newOrg("close-support");
    const operatorId = await operatorWithGrant(org);
    const support = await ctxOf(operatorId, org.slug);
    expect(support.support).toBeDefined();
    expect(await codeOf(requestClosure(support, { confirmSlug: org.slug }, closureDeps()))).toBe(
      "FORBIDDEN",
    );

    const demo = await newOrg("close-demo");
    await admin.query(`update organizations set is_demo = true where id = $1`, [demo.orgId]);
    const demoCtx = await ctxOf(demo.ownerId, demo.slug);
    expect(demoCtx.isDemo).toBe(true);
    expect(await codeOf(requestClosure(demoCtx, { confirmSlug: demo.slug }, closureDeps()))).toBe(
      "FORBIDDEN",
    );
    expect((await subscriptionOf(demo.orgId)).status).not.toBe("closed");
  });

  // AC5
  it("refuses an organisation that is already closed with INVALID_TRANSITION", async () => {
    const org = await newOrg("close-twice");
    await requestClosure(org.ownerCtx, { confirmSlug: org.slug }, closureDeps());
    const closed = await ctxOf(org.ownerId, org.slug);
    expect(closed.subscriptionStatus).toBe("closed");
    expect(await codeOf(requestClosure(closed, { confirmSlug: org.slug }, closureDeps()))).toBe(
      "INVALID_TRANSITION",
    );
    expect(await auditRows(org.orgId, "org.closed")).toHaveLength(1);
  });
});

describe("a closed organisation (AC6)", () => {
  let f: Awaited<ReturnType<typeof seedWriteFixtures>>;
  let org: Org;
  const staff = {} as Record<"admin" | "warden" | "accountant" | "maintenance", string>;
  let residentUserId: string;
  let operatorId: string;
  let ownerCtx: Ctx;

  beforeAll(async () => {
    f = await seedWriteFixtures("closed");
    org = f.org;
    for (const role of ["admin", "warden", "accountant", "maintenance"] as const) {
      staff[role] = (await newStaff(org, role)).userId;
    }
    // A resident with a portal login.
    residentUserId = `resident-${letters(8)}`;
    await admin.query(
      `insert into "user" (id, name, email, email_verified) values ($1, $1, $2, true)`,
      [residentUserId, `${residentUserId}@portal.example`],
    );
    await admin.query(
      `insert into memberships (org_id, user_id, role, all_properties) values ($1, $2, 'resident', false)`,
      [org.orgId, residentUserId],
    );
    await admin.query(`update residents set user_id = $1 where id = $2`, [
      residentUserId,
      f.residentId,
    ]);
    operatorId = await operatorWithGrant(org);
    // Close it.
    await requestClosure(org.ownerCtx, { confirmSlug: org.slug }, closureDeps());
    ownerCtx = await ctxOf(org.ownerId, org.slug);
  }, 60_000);

  // AC6
  it("keeps the owner's reads and export, and refuses every write with ORG_READ_ONLY", async () => {
    expect(ownerCtx.subscriptionStatus).toBe("closed");
    expect(ownerCtx.closedAt).toBeInstanceOf(Date);
    expect(ownerCtx.purgeAfter).toBeInstanceOf(Date);
    expect((await listProperties(ownerCtx, {}, deps)).properties.length).toBeGreaterThan(0);
    const exported = await requestOrgExport(ownerCtx, {
      database,
      clock: fakeClock(new Date()),
      logger: createLogger({ level: "silent" }),
      storage: residentDeps.storage,
      limits: {
        ORG_EXPORT_MAX_ROWS: 500_000,
        ORG_EXPORT_BUDGET_SECONDS: 40,
        ORG_EXPORT_MAX_PER_DAY: 5,
        ORG_EXPORT_KEEP_DAYS: 7,
      },
    });
    expect(exported.status).toBe("ready");

    const snapshot = async () =>
      (
        await admin.query(
          `select (select count(*) from properties where org_id = $1) as p,
                  (select count(*) from residents where org_id = $1) as r,
                  (select count(*) from stays where org_id = $1) as s,
                  (select count(*) from invitations where org_id = $1) as i,
                  (select count(*) from memberships where org_id = $1) as m,
                  (select count(*) from audit_log where org_id = $1) as a`,
          [org.orgId],
        )
      ).rows[0];
    const before = await snapshot();
    for (const [name, write] of Object.entries(writeActions(ownerCtx, f))) {
      expect(await codeOf(write()), name).toBe("ORG_READ_ONLY");
    }
    expect(await snapshot()).toEqual(before);
  });

  // AC6
  it("says it is closed, not that the plan lapsed", async () => {
    const error = await requestClosure(ownerCtx, { confirmSlug: org.slug }, closureDeps()).catch(
      (e: unknown) => e,
    );
    expect((error as AppError).code).toBe("INVALID_TRANSITION");
    const write = await writeActions(ownerCtx, f).createProperty!().catch((e: unknown) => e);
    expect((write as AppError).message).toMatch(/closed/i);
    expect((write as AppError).message).not.toMatch(/plan has lapsed/i);
  });

  // AC6
  it.each(["admin", "warden", "accountant", "maintenance"] as const)(
    "gives a %s with an existing session NOT_FOUND from getCtx, an action and the document route",
    async (role) => {
      const result = await resolveCtx(database, session(staff[role]), org.slug);
      expect(result).toEqual({ status: "not-found" });
      // A server action resolves its context with ctxOrThrow.
      expect(() => ctxOrThrow(result)).toThrow(/couldn't find/);
      // The document route answers 404, like an unknown organisation.
      state.userId = staff[role];
      const { GET } = await import("../../src/app/api/documents/[documentId]/route");
      const response = await GET(
        new Request(
          `http://localhost/api/documents/00000000-0000-4000-8000-000000000000?org=${org.slug}`,
        ),
        {
          params: Promise.resolve({ documentId: "00000000-0000-4000-8000-000000000000" }),
        } as never,
      );
      expect(response.status).toBe(404);
      // Their membership is untouched: reopening restores it.
      const { rows } = await admin.query(
        `select status from memberships where org_id = $1 and user_id = $2`,
        [org.orgId, staff[role]],
      );
      expect(rows[0].status).toBe("active");
    },
  );

  // AC6
  it("lists the organisation as closed without a link for staff, and with one for the owner", async () => {
    const list = await userMemberships(database, staff.warden);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ orgSlug: org.slug, role: "warden", orgClosed: true });
    // Only closed for a warden: the landing is the picker, not a 404 page.
    expect(landingPath(list)).toBe("/orgs");
    const owner = await userMemberships(database, org.ownerId);
    expect(owner[0]).toMatchObject({ role: "owner", orgClosed: true });
    expect(landingPath(owner)).toBe(`/o/${org.slug}`);
  });

  // AC6
  it("gives a support operator 404, even with a grant made before closure", async () => {
    expect(await resolveCtx(database, session(operatorId), org.slug)).toEqual({
      status: "not-found",
    });
    // Defence in depth: an unrevoked grant for a closed organisation is refused too.
    const rogue = `operator-${letters(8)}`;
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [rogue, `${rogue}@platform.example`],
    );
    await admin.query(
      `insert into platform_roles (user_id, role) values ($1, 'support_operator')`,
      [rogue],
    );
    await admin.query(
      `insert into support_access_grants (org_id, operator_user_id, granted_by, reason, expires_at)
       values ($1, $2, $3, 'rogue', now() + interval '1 day')`,
      [org.orgId, rogue, org.ownerId],
    );
    expect(await resolveCtx(database, session(rogue), org.slug)).toEqual({ status: "not-found" });
  });

  // AC6
  it("keeps the resident's portal readable and refuses their writes with ORG_READ_ONLY", async () => {
    const portal = await resolvePortalCtx(database, {
      ...session(residentUserId),
      twoFactorEnabled: false,
    });
    expect(portal.status).toBe("ok");
    if (portal.status !== "ok") return;
    expect(portal.ctx.subscriptionStatus).toBe("closed");
    const own = await getOwnResident(portal.ctx, { residentId: f.residentId }, residentDeps);
    expect(own.id).toBe(f.residentId);
    expect(
      await codeOf(
        updateOwnProfile(
          portal.ctx,
          { residentId: f.residentId, phone: "9876500777" },
          residentDeps,
        ),
      ),
    ).toBe("ORG_READ_ONLY");
  });

  // AC6
  it("shows the notice to owners and residents, with Reopen for owners only", () => {
    const closedAt = new Date("2026-12-07T10:00:00Z");
    const purgeAfter = new Date("2027-01-06T10:00:00Z");
    const owner = renderToStaticMarkup(
      createElement(ClosedNotice, {
        orgName: "Sunrise PG",
        closedAt,
        purgeAfter,
        reopenHref: "/o/sunrise-pg/account",
      }),
    );
    expect(owner).toContain('role="status"');
    expect(owner).toContain("Sunrise PG was closed on 7 Dec 2026.");
    expect(owner).toContain("Its data will be deleted on 6 Jan 2027.");
    expect(owner).toContain(">Reopen</a>");
    const resident = renderToStaticMarkup(
      createElement(ClosedNotice, { orgName: "Sunrise PG", closedAt, purgeAfter }),
    );
    expect(resident).toContain('role="status"');
    expect(resident).not.toContain("Reopen");
  });

  // AC6
  it("refuses the platform's plan, trial, renewal and status changes with INVALID_TRANSITION", async () => {
    const platform = {
      userId: "platform-closure-admin",
      sessionId: "s",
      name: "Operator",
      email: "operator@platform.example",
      roles: ["platform_admin" as const],
    };
    const platformDeps = { database, limits: { GRACE_DAYS: 7, PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } };
    const before = await subscriptionOf(org.orgId);
    for (const [name, call] of Object.entries({
      changePlan: () =>
        changePlan(platform, { orgId: org.orgId, planCode: "business" }, platformDeps),
      extendTrial: () => extendTrial(platform, { orgId: org.orgId, days: 7 }, platformDeps),
      recordRenewal: () =>
        recordRenewal(
          platform,
          { orgId: org.orgId, periodEnd: new Date(Date.now() + 30 * DAY) },
          platformDeps,
        ),
      setSubscriptionStatus: () =>
        setSubscriptionStatus(
          platform,
          { orgId: org.orgId, status: "active", reason: "Try" },
          platformDeps,
        ),
    })) {
      expect(await codeOf(call()), name).toBe("INVALID_TRANSITION");
    }
    expect(await subscriptionOf(org.orgId)).toEqual(before);
  });
});

describe("reopenOrganisation (AC7)", () => {
  // AC7
  it("restores the stored status one second before purge_after; staff are back, grants and invitations stay revoked", async () => {
    const org = await newOrg("reopen-ok");
    const warden = await newStaff(org, "warden");
    const operatorId = await operatorWithGrant(org);
    await pendingInvitation(org);
    const clock = fakeClock(T0);
    const d = closureDeps(clock);
    await requestClosure(org.ownerCtx, { confirmSlug: org.slug }, d);
    expect((await resolveCtx(database, session(warden.userId), org.slug)).status).toBe("not-found");

    clock.set(new Date(new Date("2027-01-06T10:00:00Z").getTime() - 1000));
    const closed = await ctxOf(org.ownerId, org.slug);
    const result = await reopenOrganisation(closed, d);
    expect(result.status).toBe("trialing");
    const row = await subscriptionOf(org.orgId);
    expect(row).toMatchObject({
      status: "trialing",
      status_before_closure: null,
      closed_at: null,
      purge_after: null,
      closed_by: null,
    });
    // Staff are back.
    const back = await resolveCtx(database, session(warden.userId), org.slug);
    expect(back.status).toBe("ok");
    // Revoked grants and invitations are not restored.
    expect(await resolveCtx(database, session(operatorId), org.slug)).toEqual({
      status: "not-found",
    });
    const { rows: pending } = await admin.query(
      `select 1 from invitations where org_id = $1 and accepted_at is null and revoked_at is null`,
      [org.orgId],
    );
    expect(pending).toHaveLength(0);
    const audit = await auditRows(org.orgId, "org.reopened");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_id: org.orgId, after: { status: "trialing" } });
    // And it can be closed again.
    await requestClosure(await ctxOf(org.ownerId, org.slug), { confirmSlug: org.slug }, d);
    expect((await subscriptionOf(org.orgId)).status).toBe("closed");
  });

  // AC7
  it("comes back in grace or read_only when its trial ended while it was closed", async () => {
    for (const [label, closedDays, expected] of [
      ["grace", 5, "grace"],
      ["readonly", 20, "read_only"],
    ] as const) {
      const org = await newOrg(`reopen-${label}`);
      const clock = fakeClock(T0);
      await setSubscription(org, {
        status: "trialing",
        trialEndsAt: new Date(new Date(T0).getTime() + DAY),
      });
      const d = closureDeps(clock);
      await requestClosure(await ctxOf(org.ownerId, org.slug), { confirmSlug: org.slug }, d);
      clock.advance(closedDays * DAY);
      await reopenOrganisation(await ctxOf(org.ownerId, org.slug), d);
      const result = await resolveCtx(database, session(org.ownerId), org.slug, {
        clock,
        graceDays: grace,
      });
      expect(result.status).toBe("ok");
      if (result.status === "ok") expect(result.ctx.subscriptionStatus).toBe(expected);
    }
  });

  // AC7
  it("refuses at exactly purge_after with INVALID_TRANSITION", async () => {
    const org = await newOrg("reopen-late");
    const clock = fakeClock(T0);
    const d = closureDeps(clock);
    await requestClosure(org.ownerCtx, { confirmSlug: org.slug }, d);
    const closed = await ctxOf(org.ownerId, org.slug);
    clock.set("2027-01-06T10:00:00Z");
    expect(await codeOf(reopenOrganisation(closed, d))).toBe("INVALID_TRANSITION");
    clock.set("2027-02-06T10:00:00Z");
    expect(await codeOf(reopenOrganisation(closed, d))).toBe("INVALID_TRANSITION");
    expect((await subscriptionOf(org.orgId)).status).toBe("closed");
    expect(await auditRows(org.orgId, "org.reopened")).toHaveLength(0);
  });

  // AC7
  it("refuses a non-owner with FORBIDDEN, and an organisation that isn't closed", async () => {
    const org = await newOrg("reopen-forbidden");
    const d = closureDeps();
    expect(await codeOf(reopenOrganisation(org.ownerCtx, d))).toBe("INVALID_TRANSITION");
    // A context built while the organisation was open (a stale session) is refused by role.
    const adminMember = await newStaff(org, "admin");
    await requestClosure(org.ownerCtx, { confirmSlug: org.slug }, d);
    expect(await codeOf(reopenOrganisation(adminMember.ctx, d))).toBe("FORBIDDEN");
    expect((await subscriptionOf(org.orgId)).status).toBe("closed");
  });
});
