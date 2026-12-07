import { sql } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { createProperty } from "@/server/inventory/properties";
import {
  changePlan,
  extendTrial,
  listOrganisations,
  recordRenewal,
  setSubscriptionStatus,
} from "@/server/platform";
import type { PlatformCtx } from "@/server/identity/platform";
import { effectiveStatus } from "@/server/subscriptions/status";
import { subscriptionFor } from "@/server/subscriptions/service";
import {
  codeOf,
  database,
  deps,
  newOrg,
  pool,
  setPlan,
  setSubscription,
  type Org,
} from "../support/inventory";

/**
 * The platform console's services against the real database as app_rw
 * (subscriptions-and-support-04): AC4 (platform.manage, PLAN_BELOW_USAGE, audit in the target
 * organisation) and AC2's renewal boundaries on a fake clock.
 */
afterAll(() => pool.end());

const DAY = 86_400_000;
const T0 = new Date("2030-01-10T10:00:00.000Z");
const clock = fakeClock(T0);
const platform = { database, clock, limits: { GRACE_DAYS: 7, PAGE_SIZE: 50, MAX_PAGE_SIZE: 100 } };
const admin: PlatformCtx = {
  userId: "platform-admin-user",
  sessionId: "s",
  name: "Admin",
  email: "admin@platform.example",
  roles: ["platform_admin"],
};
const operator: PlatformCtx = { ...admin, userId: "operator-user", roles: ["support_operator"] };
const nobody: PlatformCtx = { ...admin, userId: "nobody-user", roles: [] };
const base = { name: "Console House", address: "1 Test Road", mode: "pg" as const };

async function auditOf(org: Org, action: string) {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (
        await tx.execute<{ actor_user_id: string; actor_role: string; reason: string | null }>(
          sql`select actor_user_id, actor_role, reason from audit_log where action = ${action}`,
        )
      ).rows,
    database,
  );
}

async function stored(org: Org) {
  return withTenant({ orgId: org.orgId }, (tx) => subscriptionFor(tx, org.orgId), database);
}

describe("platform actions need platform.manage (AC4)", () => {
  it("an org owner, a support operator and a user without a platform role → FORBIDDEN", async () => {
    // AC4
    const org = await newOrg("plat-forbidden");
    for (const who of [operator, nobody]) {
      expect(await codeOf(changePlan(who, { orgId: org.orgId, planCode: "free" }, platform))).toBe(
        "FORBIDDEN",
      );
      expect(await codeOf(extendTrial(who, { orgId: org.orgId, days: 5 }, platform))).toBe(
        "FORBIDDEN",
      );
      expect(
        await codeOf(recordRenewal(who, { orgId: org.orgId, periodEnd: "2031-01-01" }, platform)),
      ).toBe("FORBIDDEN");
      expect(
        await codeOf(
          setSubscriptionStatus(
            who,
            { orgId: org.orgId, status: "read_only", reason: "x" },
            platform,
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(await codeOf(listOrganisations(who, {}, platform))).toBe("FORBIDDEN");
    }
    // An organisation's own owner, as a platform user without roles, changes nothing either.
    const ownerAsPlatform: PlatformCtx = { ...admin, userId: org.ownerId, roles: [] };
    expect(
      await codeOf(changePlan(ownerAsPlatform, { orgId: org.orgId, planCode: "free" }, platform)),
    ).toBe("FORBIDDEN");
    expect((await stored(org))!.plan.code).toBe("professional");
    expect(await auditOf(org, "subscription.plan_changed")).toEqual([]);
  });
});

describe("changePlan (AC4)", () => {
  it("refuses a plan below current usage and changes nothing", async () => {
    // AC4
    const org = await newOrg("plat-below");
    await createProperty(org.ownerCtx, { ...base, code: "PB-1" }, deps);
    await createProperty(org.ownerCtx, { ...base, code: "PB-2" }, deps);
    expect(await codeOf(changePlan(admin, { orgId: org.orgId, planCode: "free" }, platform))).toBe(
      "PLAN_BELOW_USAGE",
    );
    expect((await stored(org))!.plan.code).toBe("professional");
    expect(await auditOf(org, "subscription.plan_changed")).toEqual([]);
  });

  it("changes the plan and audits it in the target organisation", async () => {
    // AC4
    const org = await newOrg("plat-change");
    expect(
      await codeOf(changePlan(admin, { orgId: org.orgId, planCode: "business" }, platform)),
    ).toBe("ok");
    expect((await stored(org))!.plan.code).toBe("business");
    expect(await auditOf(org, "subscription.plan_changed")).toEqual([
      { actor_user_id: admin.userId, actor_role: "platform_admin", reason: null },
    ]);
  });

  it("an unknown plan is VALIDATION_FAILED; an unknown or invalid organisation is NOT_FOUND", async () => {
    // AC4
    const org = await newOrg("plat-unknown");
    expect(await codeOf(changePlan(admin, { orgId: org.orgId, planCode: "nope" }, platform))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      await codeOf(
        changePlan(
          admin,
          { orgId: "00000000-0000-4000-8000-000000000000", planCode: "free" },
          platform,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(await codeOf(changePlan(admin, { orgId: "nope", planCode: "free" }, platform))).toBe(
      "NOT_FOUND",
    );
  });
});

describe("trial, renewal and status (AC2, AC4)", () => {
  it("extendTrial adds up to 30 days from the later of the trial end and now, audited", async () => {
    // AC4
    const org = await newOrg("plat-trial");
    await setSubscription(org, {
      status: "trialing",
      trialEndsAt: new Date(T0.getTime() - 3 * DAY),
    });
    await expect(
      extendTrial(admin, { orgId: org.orgId, days: 31 }, platform),
    ).rejects.toBeInstanceOf(ZodError);
    const result = await extendTrial(admin, { orgId: org.orgId, days: 10 }, platform);
    expect(result.trialEndsAt).toEqual(new Date(T0.getTime() + 10 * DAY));
    expect((await auditOf(org, "subscription.trial_extended")).length).toBe(1);
  });

  it("recordRenewal: active until the period end, then grace, then read_only, at the exact boundaries", async () => {
    // AC2
    const org = await newOrg("plat-renew");
    const periodEnd = new Date(T0.getTime() + 30 * DAY);
    expect(
      await codeOf(
        recordRenewal(admin, { orgId: org.orgId, periodEnd: T0.toISOString() }, platform),
      ),
    ).toBe("VALIDATION_FAILED");
    await recordRenewal(admin, { orgId: org.orgId, periodEnd }, platform);
    const sub = (await stored(org))!;
    const at = (ms: number) =>
      effectiveStatus(
        {
          status: sub.storedStatus,
          trialEndsAt: sub.trialEndsAt,
          currentPeriodEnd: sub.currentPeriodEnd,
        },
        new Date(ms),
        7,
      ).status;
    expect(sub.storedStatus).toBe("active");
    expect(at(periodEnd.getTime() - 1)).toBe("active");
    expect(at(periodEnd.getTime())).toBe("grace");
    expect(at(periodEnd.getTime() + 7 * DAY - 1)).toBe("grace");
    expect(at(periodEnd.getTime() + 7 * DAY)).toBe("read_only");
    expect((await auditOf(org, "subscription.renewed")).length).toBe(1);
  });

  it("setSubscriptionStatus needs a reason and records it", async () => {
    // AC4
    const org = await newOrg("plat-status");
    await expect(
      setSubscriptionStatus(
        admin,
        { orgId: org.orgId, status: "read_only", reason: " " },
        platform,
      ),
    ).rejects.toBeInstanceOf(ZodError);
    await setSubscriptionStatus(
      admin,
      { orgId: org.orgId, status: "read_only", reason: "Chargeback" },
      platform,
    );
    expect((await stored(org))!.storedStatus).toBe("read_only");
    expect(await auditOf(org, "subscription.status_set")).toEqual([
      { actor_user_id: admin.userId, actor_role: "platform_admin", reason: "Chargeback" },
    ]);
  });
});

describe("listOrganisations (AC4)", () => {
  it("lists organisations with plan, status and usage, searchable", async () => {
    // AC4
    const org = await newOrg("plat-list");
    await setPlan(org, "starter");
    await createProperty(org.ownerCtx, { ...base, code: "PL-1" }, deps);
    const page = await listOrganisations(
      admin,
      { q: "plat-list" },
      { database, limits: platform.limits },
    );
    const row = page.rows.find((r) => r.orgId === org.orgId)!;
    expect(row.plan?.code).toBe("starter");
    expect(row.status?.status).toBe("trialing");
    expect(row.usage).toEqual({ beds: 0, properties: 1 });
    expect(page.total).toBeGreaterThanOrEqual(1);
    expect((await listOrganisations(admin, { q: "zzz-no-such-org-%_" }, platform)).rows).toEqual(
      [],
    );
  });
});
