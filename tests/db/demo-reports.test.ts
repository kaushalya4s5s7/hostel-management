import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { seedDemoStays } from "@/server/allocation/demo";
import { seedDemoBilling } from "@/server/billing/demo";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { demoReceiptPng, seedDemoReports } from "@/server/expenses/demo";
import { createLocalStorage } from "@/server/files/local";
import { matchesContentType } from "@/server/files/magic";
import { resolveCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoMaintenance } from "@/server/maintenance/demo";
import { commandCentre } from "@/server/reports";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { LIMITS } from "../support/billing";

/**
 * The demo expenses (dashboard-and-reports-05, AC18; ADR-017) against the real database as
 * app_rw: about ten across the categories over two months, one with a stored receipt, one void;
 * the demo's command centre shows a non-zero number for every metric; seeding twice changes
 * nothing.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const clock = fakeClock("2027-03-08T06:00:00Z");

async function seed() {
  const dir = await mkdtemp(join(tmpdir(), "hostel-demo-reports-"));
  const storage = createLocalStorage({
    dir,
    secret: "test-only-secret-0123456789abcdef-demo-reports",
  });
  const site: DemoSite = {
    name: `Demo Reports ${run}`,
    slug: `demo-rep-${run}`,
    emailDomain: `${run}.demo-rep.example`,
  };
  const demo = await seedDemo(database, site);
  const account = (role: string) => demo.accounts.find((a) => a.role === role)!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: account("resident").userId,
    residentEmail: account("resident").email,
    emailDomain: site.emailDomain,
  });
  await seedDemoStays(database, { orgId: demo.orgId }, clock);
  await seedDemoBilling(database, { orgId: demo.orgId }, clock, LIMITS);
  await seedDemoMaintenance(database, {
    orgId: demo.orgId,
    maintenanceUserId: account("maintenance").userId,
    wardenUserId: account("warden").userId,
    residentUserId: account("resident").userId,
  });
  const reports = () =>
    seedDemoReports(
      database,
      { orgId: demo.orgId, recordedByUserId: account("owner").userId },
      clock,
      storage,
    );
  return { demo, account, storage, dir, reports, site };
}

const rowsOf = <T extends Record<string, unknown>>(orgId: string, query: ReturnType<typeof sql>) =>
  withTenant({ orgId }, async (tx) => (await tx.execute<T>(query)).rows, database);

describe("the demo expenses (AC18)", () => {
  // AC18
  it("adds ten expenses across the categories, one with a stored receipt and one void", async () => {
    const { demo, reports, storage } = await seed();
    expect((await reports()).expensesCreated).toBe(10);
    const rows = await rowsOf<{
      category: string;
      voided: boolean;
      receipt_document_id: string | null;
      spent_on: string;
    }>(
      demo.orgId,
      sql`select category, (voided_at is not null) as voided, receipt_document_id, spent_on::text
            from expenses order by spent_on`,
    );
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((row) => row.category)).size).toBeGreaterThanOrEqual(6);
    expect(rows.filter((row) => row.voided)).toHaveLength(1);
    expect(rows.filter((row) => row.receipt_document_id)).toHaveLength(1);
    // Over the last two months: from 55 days ago to 3 days ago (property date 2027-03-08).
    expect(rows[0]!.spent_on).toBe("2027-01-12");
    expect(rows.at(-1)!.spent_on).toBe("2027-03-05");
    const [doc] = await rowsOf<{ storage_key: string; content_type: string; status: string }>(
      demo.orgId,
      sql`select storage_key, content_type, status from documents where owner_type = 'expense'`,
    );
    expect(doc).toMatchObject({ content_type: "image/png", status: "uploaded" });
    const head = await storage.readHead(doc!.storage_key, 16);
    expect(head.exists).toBe(true);
    if (head.exists) expect(matchesContentType(head.head, "image/png")).toBe(true);
    expect(matchesContentType(demoReceiptPng().subarray(0, 16), "image/png")).toBe(true);
  });

  // AC18
  it("gives the demo's command centre a non-zero number for every metric", async () => {
    const { demo, account, reports } = await seed();
    await reports();
    const owner = account("owner");
    const result = await resolveCtx(
      database,
      {
        sessionId: `s-${owner.userId}`,
        userId: owner.userId,
        name: owner.email,
        email: owner.email,
        emailVerified: true,
        twoFactorEnabled: true,
        activeMembershipId: null,
      },
      demo.slug,
    );
    if (result.status !== "ok") throw new Error("no ctx for the demo owner");
    const centre = await commandCentre(
      result.ctx,
      {},
      {
        database,
        clock,
        limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, DASHBOARD_WINDOW_DAYS: 7 },
      },
    );
    const m = centre.metrics;
    expect(m.occupancy!.occupied).toBeGreaterThan(0);
    expect(m.vacancy!.vacant).toBeGreaterThan(0);
    expect(m.arrivals!.count).toBeGreaterThan(0);
    expect(m.overdue!.invoices).toBeGreaterThan(0);
    expect(m.tickets!.count).toBeGreaterThan(0);
  });

  // AC18
  it("changes nothing when seeded twice", async () => {
    const { demo, reports, dir } = await seed();
    await reports();
    const snapshot = () =>
      rowsOf(
        demo.orgId,
        sql`select (select count(*) from expenses)::int as expenses,
                   (select count(*) from documents where owner_type = 'expense')::int as documents,
                   (select count(*) from audit_log)::int as audit,
                   (select string_agg(id::text || coalesce(receipt_document_id::text, '') ||
                                      coalesce(voided_at::text, ''), ',' order by id) from expenses) as state`,
      );
    const before = await snapshot();
    expect((await reports()).expensesCreated).toBe(0);
    expect(await snapshot()).toEqual(before);
    void dir;
  });
});
