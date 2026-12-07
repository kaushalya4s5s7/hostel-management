import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { seedDemoStays } from "@/server/allocation/demo";
import { seedDemoBilling } from "@/server/billing/demo";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoPayments } from "@/server/payments/demo";
import { seedDemoResidents } from "@/server/residents/demo";
import { ownNotice } from "@/server/settlement";
import { seedDemoCheckout } from "@/server/settlement/demo";
import { appDatabaseUrl } from "../support/database";
import { LIMITS } from "../support/billing";
import { assertSettlementInvariants } from "../support/settlement";

/**
 * The demo checkout (checkout-and-settlement-06, AC22; ADR-017), against the real database as
 * app_rw: one active notice (the demo resident's), one resident who moved out with a settlement
 * waiting for approval (two deductions, one evidence file) and one refunded settlement; the demo
 * resident sees their notice in the portal; seeding twice changes nothing.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const storage = createLocalStorage({
  dir: join(tmpdir(), `hostel-demo-checkout-${run}`),
  secret: "test-only-secret-0123456789abcdef-demo-checkout",
});

const rows = <T extends Record<string, unknown>>(orgId: string, query: ReturnType<typeof sql>) =>
  withTenant({ orgId }, async (tx) => (await tx.execute<T>(query)).rows, database);

describe("the demo checkout (AC22)", () => {
  // AC22
  it("seeds a notice, a pending settlement and a refunded one; the demo resident sees the notice; twice changes nothing", async () => {
    const site: DemoSite = {
      name: `Demo Checkout ${run}`,
      slug: `demo-chk-${run}`,
      emailDomain: `${run}.demo-chk.example`,
    };
    const clock = fakeClock("2027-01-20T06:00:00Z");
    const demo = await seedDemo(database, site);
    const resident = demo.accounts.find((a) => a.role === "resident")!;
    await seedDemoResidents(database, {
      orgId: demo.orgId,
      residentUserId: resident.userId,
      residentEmail: resident.email,
      emailDomain: site.emailDomain,
    });
    await seedDemoStays(database, { orgId: demo.orgId }, clock);
    await seedDemoBilling(database, { orgId: demo.orgId }, clock, LIMITS);
    await seedDemoPayments(
      database,
      { orgId: demo.orgId, residentUserId: resident.userId },
      clock,
      { storage },
    );
    const checkoutSite = {
      orgId: demo.orgId,
      accounts: demo.accounts,
      residentUserId: resident.userId,
    };
    const result = await seedDemoCheckout(database, checkoutSite, clock, {
      storage,
      limits: LIMITS,
    });
    expect(result).toEqual({ noticesCreated: 3, settlementsCreated: 2 });

    const orgId = demo.orgId;
    const byStatus = await rows<{ status: string; n: string }>(
      orgId,
      sql`select status, count(*)::text as n from settlements group by 1 order by 1`,
    );
    const pending = byStatus.find((r) => r.status === "pending_approval");
    const refunded = byStatus.find((r) => r.status === "refunded");
    expect(pending?.n).toBe("1");
    expect(refunded?.n).toBe("1");

    const deductions = await rows<{ n: string }>(
      orgId,
      sql`select count(*)::text as n from settlement_deductions d
           join settlements s on s.id = d.settlement_id where s.status = 'pending_approval'`,
    );
    expect(deductions[0]!.n).toBe("2");
    const evidence = await rows<{ n: string }>(
      orgId,
      sql`select count(*)::text as n from documents where owner_type = 'settlement' and kind = 'evidence'`,
    );
    expect(evidence[0]!.n).toBe("1");
    const active = await rows<{ n: string }>(
      orgId,
      sql`select count(*)::text as n from notices where status = 'active'`,
    );
    expect(active[0]!.n).toBe("1");

    // The demo resident sees their notice in the portal.
    const portal = await resolvePortalCtx(database, {
      sessionId: "s-demo-checkout",
      userId: resident.userId,
      name: "Demo",
      email: resident.email,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    });
    if (portal.status !== "ok") throw new Error("no portal ctx");
    const own = await ownNotice(portal.ctx, { database, clock });
    expect(own.notice).toMatchObject({ status: "active" });
    await assertSettlementInvariants({ orgId });

    // Seeding twice changes nothing.
    const counts = () =>
      rows(
        orgId,
        sql`select (select count(*) from notices) as n, (select count(*) from settlements) as s,
                   (select count(*) from refunds) as r, (select count(*) from ledger_transactions) as l`,
      );
    const before = await counts();
    const again = await seedDemoCheckout(database, checkoutSite, clock, {
      storage,
      limits: LIMITS,
    });
    expect(again).toEqual({ noticesCreated: 0, settlementsCreated: 0 });
    expect(await counts()).toEqual(before);
  });
});
