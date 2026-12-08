import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import { getPortalHome } from "@/server/residents";
import { placeStay } from "../support/billing";
import { codeOf, database, pool, setSubscription } from "../support/inventory";
import { newResidentAccount, newSite, raise, setTicket, type Site } from "../support/maintenance";

/**
 * The resident's Home data (resident-portal-04, AC12): each fixture state, bounded and own only.
 */
afterAll(() => pool.end());

let site: Site;

beforeAll(async () => {
  site = await newSite("portalhome");
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
});

const home = (ctx: Ctx) => getPortalHome(ctx, { database });

async function notify(userId: string, title: string, kind: string, minute: number) {
  await withTenant(
    site.org,
    (tx) =>
      tx.execute(sql`
        insert into notifications (org_id, user_id, kind, title, dedup_key, created_at)
        values (${site.org.orgId}::uuid, ${userId}, ${kind}, ${title}, ${randomUUID()},
                '2026-12-01T00:00:00Z'::timestamptz + (${minute} || ' minutes')::interval)`),
    database,
  );
}

async function portalAt(userId: string, at: string): Promise<Ctx> {
  const result = await resolvePortalCtx(
    database,
    {
      sessionId: `s-${userId}`,
      userId,
      name: userId,
      email: `${userId}@maintenance.example`,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    },
    { clock: fakeClock(at) },
  );
  if (result.status !== "ok") throw new Error("no portal ctx");
  return result.ctx;
}

describe("Home data (AC12)", () => {
  // AC12
  it("a prospect without a stay: no bed, no complaints, no announcements", async () => {
    const who = await newResidentAccount(site.org, site.p1, "Prospect Home");
    expect(await home(who.ctx)).toEqual({
      resident: { id: who.residentId, onboardingStatus: "not_invited", stepsDone: 0 },
      stay: null,
      complaints: { open: 0, newest: null },
      announcements: [],
    });
  });

  // AC12
  it("an expected arrival shows the arrival date and phase", async () => {
    const who = await newResidentAccount(site.org, site.p1, "Arriving Home");
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed1,
      residentId: who.residentId,
      from: "2026-12-20",
      expected: true,
    });
    expect((await home(who.ctx)).stay).toMatchObject({
      phase: "expected",
      startDate: "2026-12-20",
      endDate: null,
    });
  });

  // AC12
  it("a checked-in resident sees bed, open complaints and the latest three announcements newest first", async () => {
    const who = await newResidentAccount(site.org, site.p1, "Living Home");
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed2,
      residentId: who.residentId,
      from: "2026-12-01",
      ratePaise: 900_000,
    });
    const first = await raise(who.ctx, { propertyId: site.p1, title: "First leak" });
    const second = await raise(who.ctx, { propertyId: site.p1, title: "Second leak" });
    const third = await raise(who.ctx, { propertyId: site.p1, title: "Third leak" });
    await setTicket(site.org.orgId, third.ticketId, { status: "closed", closedAt: new Date() });
    void first;
    await notify(who.userId, "Old notice", "announcement", 1);
    await notify(who.userId, "Water cut", "announcement", 2);
    await notify(who.userId, "Fire drill", "announcement_urgent", 3);
    await notify(who.userId, "Rent reminder", "ticket_update", 4);
    await notify(who.userId, "Wifi change", "announcement", 5);

    const data = await home(who.ctx);
    expect(data.stay).toMatchObject({
      phase: "checked_in",
      startDate: "2026-12-01",
      monthlyRatePaise: 900_000,
      billingCycle: "monthly",
    });
    // Two open (the third is closed); the newest ticket is the closed one.
    expect(data.complaints.open).toBe(2);
    expect(data.complaints.newest).toMatchObject({ id: third.ticketId, status: "closed" });
    void second;
    expect(data.announcements.map((a) => [a.title, a.urgent])).toEqual([
      ["Wifi change", false],
      ["Fire drill", true],
      ["Water cut", false],
    ]);
  });

  // review-round-1 AC6 (TD181): a resolved complaint is waiting for the resident, not open.
  it("counts open, assigned, in progress and reopened complaints, not resolved or closed", async () => {
    const who = await newResidentAccount(site.org, site.p1, "Counting Home");
    const made = [];
    for (const title of ["One", "Two", "Three", "Four", "Five", "Six"]) {
      made.push(await raise(who.ctx, { propertyId: site.p1, title }));
    }
    const statuses = ["assigned", "in_progress", "reopened", "resolved", "closed"] as const;
    for (const [index, status] of statuses.entries()) {
      await setTicket(site.org.orgId, made[index + 1]!.ticketId, {
        status,
        ...(status === "closed" ? { closedAt: new Date() } : {}),
      });
    }
    // "One" stays open: open, assigned, in progress and reopened make four.
    expect((await home(who.ctx)).complaints.open).toBe(4);
  });

  // AC12
  it("a former resident gets the ended stay with its end date", async () => {
    const who = await newResidentAccount(site.org, site.p1, "Former Home");
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed1,
      residentId: who.residentId,
      from: "2027-01-01",
      to: "2027-01-31",
    });
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update residents set status = 'checked_out' where id = ${who.residentId}`),
      database,
    );
    const ctx = await portalAt(who.userId, "2027-02-10T10:00:00Z");
    expect(ctx.portalAccess).toBe("former");
    expect((await home(ctx)).stay).toMatchObject({
      phase: "ended",
      startDate: "2027-01-01",
      endDate: "2027-01-31",
    });
  });

  // AC12
  it("is read-only safe, never shows another resident's data, and is closed to ended residents", async () => {
    const mine = await newResidentAccount(site.org, site.p1, "Mine Home");
    const other = await newResidentAccount(site.org, site.p1, "Other Home");
    await raise(other.ctx, { propertyId: site.p1, title: "Their problem" });
    await notify(other.userId, "Their notice", "announcement", 9);
    const data = await home(mine.ctx);
    expect(JSON.stringify(data)).not.toContain("Their");
    expect(data.complaints.open).toBe(0);

    await setSubscription(site.org, { status: "read_only" });
    try {
      expect((await home(await portalAt(mine.userId, "2026-12-07T10:00:00Z"))).resident?.id).toBe(
        mine.residentId,
      );
    } finally {
      await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    }

    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed2,
      residentId: other.residentId,
      from: "2027-01-01",
      to: "2027-01-31",
    });
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update residents set status = 'checked_out' where id = ${other.residentId}`),
      database,
    );
    const ended = await portalAt(other.userId, "2028-06-01T10:00:00Z");
    expect(await codeOf(home(ended))).toBe("NOT_FOUND");
    // Staff don't have a portal Home.
    expect(await codeOf(home(site.org.ownerCtx))).toMatch(/^(FORBIDDEN|NOT_FOUND)$/);
  });
});
