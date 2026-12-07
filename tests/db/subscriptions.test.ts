import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { plans, subscriptions } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { seedDemo } from "@/server/identity/demo";
import { signUpOwner } from "@/server/identity/sign-up";
import { planOverview, subscriptionFor } from "@/server/subscriptions/service";
import { addDays, effectiveStatus } from "@/server/subscriptions/status";
import { adminDatabaseUrl } from "../support/database";
import { auth, database, newOrg, pool, run } from "../support/inventory";

/**
 * Plans, subscriptions and effective status (subscriptions-and-support-01): AC1 (seeded plans,
 * trial at sign-up, demo on Business, one subscription per organisation) and AC2 (effective
 * status at the exact boundaries on a fake clock).
 */
afterAll(() => pool.end());

const T0 = new Date("2026-12-07T10:00:00.000Z");
const GRACE = 7;

describe("plans and the sign-up trial (AC1)", () => {
  it("seeds the four plans with the PRD quotas", async () => {
    const rows = await database.select().from(plans).orderBy(plans.sortOrder);
    expect(rows.map((p) => [p.code, p.maxBeds, p.maxProperties, p.indicativePricePaise])).toEqual([
      ["free", 10, 1, 0],
      ["starter", 50, 1, 39_900],
      ["professional", 200, 3, 99_900],
      ["business", 750, 10, 249_900],
    ]);
  });

  it("the seed statement is idempotent (ON CONFLICT DO NOTHING)", async () => {
    const migration = readFileSync("drizzle/0018_subs_plans_seed_and_rls.sql", "utf8");
    const insert = migration.slice(
      migration.indexOf("INSERT INTO plans"),
      migration.indexOf("ON CONFLICT (code) DO NOTHING;") + "ON CONFLICT (code) DO NOTHING;".length,
    );
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      await admin.query(insert);
      await admin.query(insert);
      const { rows } = await admin.query("select count(*)::int as n from plans");
      expect(rows[0].n).toBe(4);
    } finally {
      await admin.end();
    }
  });

  it("the app role may read plans and nothing else", async () => {
    await expect(
      database.update(plans).set({ maxBeds: 10_000 }).where(eq(plans.code, "free")),
    ).rejects.toThrow();
    await expect(database.delete(plans)).rejects.toThrow();
    const [free] = await database.select().from(plans).where(eq(plans.code, "free"));
    expect(free?.maxBeds).toBe(10);
  });

  it("a new sign-up gets one trialing Professional subscription ending TRIAL_DAYS later", async () => {
    const clock = fakeClock(T0);
    const result = await signUpOwner(
      {
        name: "Trial Owner",
        email: `trial-${run}@subs.example`,
        password: "blue mango rides daily",
        orgName: `Trial ${run}`,
      },
      { database, clock, auth, trialDays: 10 },
    );
    const rows = await withTenant(
      result,
      (tx) => tx.select().from(subscriptions).where(eq(subscriptions.orgId, result.orgId)),
      database,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("trialing");
    expect(rows[0]?.trialEndsAt).toEqual(addDays(T0, 10));
    const subscription = await withTenant(
      result,
      (tx) => subscriptionFor(tx, result.orgId),
      database,
    );
    expect(subscription?.plan.code).toBe("professional");
  });

  it("without an explicit length the trial is the default 14 days", async () => {
    const org = await newOrg("trial-default");
    const subscription = await withTenant(org, (tx) => subscriptionFor(tx, org.orgId), database);
    expect(subscription?.plan.code).toBe("professional");
    expect(subscription?.storedStatus).toBe("trialing");
    const days = ((subscription?.trialEndsAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
  });

  it("there is exactly one subscription per organisation", async () => {
    const org = await newOrg("one");
    const [plan] = await database.select().from(plans).where(eq(plans.code, "free"));
    const second = withTenant(
      org,
      (tx) =>
        tx.insert(subscriptions).values({
          orgId: org.orgId,
          planId: plan!.id,
          status: "active",
        }),
      database,
    );
    await expect(second).rejects.toThrow();
    const rows = await withTenant(
      org,
      (tx) => tx.select().from(subscriptions).where(eq(subscriptions.orgId, org.orgId)),
      database,
    );
    expect(rows).toHaveLength(1);
  });

  it("another organisation's subscription is invisible (RLS)", async () => {
    const a = await newOrg("rls-a");
    const b = await newOrg("rls-b");
    const seen = await withTenant(a, (tx) => subscriptionFor(tx, b.orgId), database);
    expect(seen).toBeNull();
  });

  it("the demo organisation is active on Business with no end date", async () => {
    const slug = `subs-demo-${run}`;
    const site = { name: `Subs Demo ${run}`, slug, emailDomain: `${slug}.example` };
    const { orgId } = await seedDemo(database, site);
    const first = await withTenant({ orgId }, (tx) => subscriptionFor(tx, orgId), database);
    expect(first?.plan.code).toBe("business");
    expect(first?.storedStatus).toBe("active");
    expect(first?.currentPeriodEnd).toBeNull();
    // A visitor-proof reset: the seed puts it back.
    await withTenant(
      { orgId },
      (tx) =>
        tx.update(subscriptions).set({ status: "read_only" }).where(eq(subscriptions.orgId, orgId)),
      database,
    );
    await seedDemo(database, site);
    const again = await withTenant({ orgId }, (tx) => subscriptionFor(tx, orgId), database);
    expect(again?.storedStatus).toBe("active");
  });
});

describe("effective status at the exact boundaries (AC2)", () => {
  const trialEnd = new Date("2026-12-21T10:00:00.000Z");
  const trial = { status: "trialing" as const, trialEndsAt: trialEnd, currentPeriodEnd: null };
  const status = (row: Parameters<typeof effectiveStatus>[0], now: Date) =>
    effectiveStatus(row, now, GRACE).status;

  it("trialing until the trial end, grace for GRACE_DAYS, then read_only", () => {
    expect(status(trial, new Date(trialEnd.getTime() - 1))).toBe("trialing");
    expect(status(trial, trialEnd)).toBe("grace");
    const graceEnd = addDays(trialEnd, GRACE);
    expect(status(trial, new Date(graceEnd.getTime() - 1))).toBe("grace");
    expect(status(trial, graceEnd)).toBe("read_only");
  });

  it("active until the period end, grace, then read_only", () => {
    const periodEnd = new Date("2027-01-07T10:00:00.000Z");
    const active = { status: "active" as const, trialEndsAt: null, currentPeriodEnd: periodEnd };
    expect(status(active, new Date(periodEnd.getTime() - 1))).toBe("active");
    expect(status(active, periodEnd)).toBe("grace");
    const graceEnd = addDays(periodEnd, GRACE);
    expect(status(active, new Date(graceEnd.getTime() - 1))).toBe("grace");
    expect(status(active, graceEnd)).toBe("read_only");
  });

  it("an active subscription without an end date never lapses; manual states hold", () => {
    const open = { status: "active" as const, trialEndsAt: null, currentPeriodEnd: null };
    expect(status(open, new Date("2099-01-01T00:00:00Z"))).toBe("active");
    expect(status({ ...open, status: "read_only" }, T0)).toBe("read_only");
    expect(status({ ...open, status: "closed" }, T0)).toBe("closed");
  });

  it("reports when writes stop", () => {
    const detail = effectiveStatus(trial, T0, GRACE);
    expect(detail.readOnlyFrom).toEqual(addDays(trialEnd, GRACE));
    expect(effectiveStatus(trial, addDays(trialEnd, 1), GRACE).endsAt).toEqual(
      addDays(trialEnd, GRACE),
    );
  });

  it("planOverview computes the status from the injected clock", async () => {
    const org = await newOrg("overview");
    const end = new Date("2026-12-21T10:00:00.000Z");
    await withTenant(
      org,
      (tx) =>
        tx
          .update(subscriptions)
          .set({ trialEndsAt: end })
          .where(eq(subscriptions.orgId, org.orgId)),
      database,
    );
    const clock = fakeClock(new Date(end.getTime() - 1));
    const limits = { GRACE_DAYS: GRACE };
    const read = async () =>
      (await planOverview(org.ownerCtx, { database, clock, limits })).status.status;
    expect(await read()).toBe("trialing");
    clock.set(end);
    expect(await read()).toBe("grace");
    clock.set(addDays(end, GRACE));
    expect(await read()).toBe("read_only");
  });
});
