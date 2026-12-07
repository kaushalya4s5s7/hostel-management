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
import { getOwnInvoice, listOwnInvoices } from "@/server/billing";
import { seedDemoBilling } from "@/server/billing/demo";
import { invoicePdfUrl } from "@/server/billing/invoice-pdf";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { LIMITS, assertBillingInvariants } from "../support/billing";

/**
 * The demo billing (billing-07, AC25; ADR-017), against the real database as app_rw: three runs
 * through the real engine around the demo resident's transfer, with deposits, a prorated first
 * invoice, the transfer's credit, one manual adjustment, one correction waiting for approval and
 * one late fee; the demo resident reads and downloads their invoices; seeding twice changes
 * nothing. Run for a date in each half of a month, because the runs follow the transfer.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);

async function seed(label: string, date: string) {
  const site: DemoSite = {
    name: `Demo Billing ${label} ${run}`,
    slug: `demo-bill-${label}-${run}`,
    emailDomain: `${label}-${run}.demo-bill.example`,
  };
  const clock = fakeClock(`${date}T06:00:00Z`);
  const demo = await seedDemo(database, site);
  const resident = demo.accounts.find((a) => a.role === "resident")!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: resident.userId,
    residentEmail: resident.email,
    emailDomain: site.emailDomain,
  });
  await seedDemoStays(database, { orgId: demo.orgId }, clock);
  const billing = await seedDemoBilling(database, { orgId: demo.orgId }, clock, LIMITS);
  return { demo, resident, billing, clock };
}

async function rows<T extends Record<string, unknown>>(
  orgId: string,
  query: ReturnType<typeof sql>,
) {
  return withTenant({ orgId }, async (tx) => (await tx.execute<T>(query)).rows, database);
}

const snapshotOf = (orgId: string) =>
  rows(
    orgId,
    sql`select (select count(*) from invoices)::int as invoices,
               (select count(*) from invoice_lines)::int as lines,
               (select count(*) from cycle_runs)::int as runs,
               (select count(*) from invoice_corrections)::int as corrections,
               (select count(*) from jobs)::int as jobs,
               (select count(*) from ledger_entries)::int as entries,
               (select count(*) from audit_log)::int as audit`,
  );

describe.each([
  // The transfer is two weeks before the date: 10 Mar here (second half of the month) ...
  ["late", "2027-03-24", ["2027-02-01", "2027-03-01", "2027-04-01"]],
  // ... and 22 Feb here (first half): the runs then are the months before last, last and this.
  ["early", "2027-03-08", ["2027-01-01", "2027-02-01", "2027-03-01"]],
] as const)("the demo billing seed, %s in the month (AC25)", (label, date, periods) => {
  // AC25
  it("completes three runs around the transfer, with the invoices of the occupied stays", async () => {
    const { demo, billing } = await seed(label, date);
    expect(billing.runsCreated).toBe(3);
    const runs = await rows<{
      period_start: string;
      status: string;
      invoices_issued: number;
      credits_issued: number;
    }>(
      demo.orgId,
      sql`select period_start::text, status, invoices_issued, credits_issued from cycle_runs order by period_start`,
    );
    expect(runs.map((r) => r.period_start)).toEqual([...periods]);
    expect(runs.every((r) => r.status === "completed")).toBe(true);
    expect(billing.invoicesIssued).toBe(runs.reduce((sum, r) => sum + r.invoices_issued, 0));

    // The three residents living there: the demo resident (moved), Rohan and Meera.
    const billed = await rows<{ full_name: string; cycle: number; deposit: number }>(
      demo.orgId,
      sql`select r.full_name,
                 count(*) filter (where i.kind = 'cycle')::int as cycle,
                 count(*) filter (where i.kind = 'deposit')::int as deposit
            from invoices i join residents r on r.id = i.resident_id
           group by r.full_name order by r.full_name`,
    );
    expect(billed).toHaveLength(3);
    // One deposit invoice per stay chain (the transfer carries the deposit).
    expect(billed.every((b) => b.deposit === 1 && b.cycle >= 1)).toBe(true);
    // Holds and expected arrivals get nothing (the other four demo residents).
    await assertBillingInvariants({ orgId: demo.orgId });
  });

  // AC25
  it("has a prorated invoice, the transfer's credit, one manual adjustment, one pending correction and one late fee", async () => {
    const { demo } = await seed(`${label}2`, date);
    const [facts] = await rows<{
      prorations: number;
      credits: number;
      credit_paise: string;
      manual: number;
      late_fees: number;
      pending: number;
      applied: number;
    }>(
      demo.orgId,
      sql`select
            (select count(*) from invoice_lines where kind = 'proration')::int as prorations,
            (select count(*) from invoices where adjustment_reason = 'stay_credit')::int as credits,
            (select coalesce(sum(total_paise), 0) from invoices where adjustment_reason = 'stay_credit')::text as credit_paise,
            (select count(*) from invoices where adjustment_reason = 'manual')::int as manual,
            (select count(*) from invoices where adjustment_reason = 'late_fee')::int as late_fees,
            (select count(*) from invoice_corrections where status = 'pending_approval')::int as pending,
            (select count(*) from invoice_corrections where status = 'applied')::int as applied`,
    );
    expect(facts!.prorations).toBeGreaterThan(0);
    expect(facts!.credits).toBe(1);
    expect(Number(facts!.credit_paise)).toBeLessThan(0);
    expect(facts!.manual).toBe(1);
    expect(facts!.late_fees).toBe(1);
    expect(facts!.pending).toBe(1);
    expect(facts!.applied).toBe(1);
    // The manual adjustment is below the approval threshold, the waiting one above it.
    const amounts = await rows<{ status: string; amount_paise: string }>(
      demo.orgId,
      sql`select status, amount_paise::text from invoice_corrections order by status`,
    );
    expect(
      amounts.map((a) => [
        a.status,
        Math.abs(Number(a.amount_paise)) >= LIMITS.APPROVAL_THRESHOLD_PAISE,
      ]),
    ).toEqual([
      ["applied", false],
      ["pending_approval", true],
    ]);
    await assertBillingInvariants({ orgId: demo.orgId });
  });

  // AC25
  it("lets the demo resident read their invoices in the portal and download a PDF", async () => {
    const { demo, resident, clock } = await seed(`${label}3`, date);
    const portal = await resolvePortalCtx(database, {
      sessionId: "s-demo-resident",
      userId: resident.userId,
      name: "Demo resident",
      email: resident.email,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    });
    if (portal.status !== "ok") throw new Error("no portal ctx");
    const deps = { database, clock, limits: LIMITS };
    const mine = await listOwnInvoices(portal.ctx, deps);
    // Their rent invoices and the deposit; the credit shows on the invoice it adjusts.
    expect(mine.length).toBeGreaterThanOrEqual(3);
    const detail = await getOwnInvoice(portal.ctx, { invoiceId: mine[0]!.id }, deps);
    expect(detail.lines.length).toBeGreaterThan(0);
    const withCredit = await Promise.all(
      mine.map((i) => getOwnInvoice(portal.ctx, { invoiceId: i.id }, deps)),
    );
    expect(withCredit.some((d) => d.adjustments.some((a) => a.reason === "stay_credit"))).toBe(
      true,
    );

    const local = createLocalStorage({
      dir: await mkdtemp(join(tmpdir(), "hostel-demo-")),
      secret: "demo-billing-test-secret-0123456789abcdef",
    });
    const { url, fileName } = await invoicePdfUrl(
      portal.ctx,
      { invoiceId: mine[0]!.id },
      { ...deps, storage: local },
    );
    const served = await local.serveDownload(new URL(url, "http://x").searchParams.get("token")!);
    expect(fileName).toBe(`${mine[0]!.number}.pdf`);
    expect(new TextDecoder().decode(served!.bytes.slice(0, 4))).toBe("%PDF");
    expect(demo.orgId).toBeTruthy();
  });

  // AC25
  it("writes every audit row as the system and changes nothing when seeded again", async () => {
    const { demo, clock } = await seed(`${label}4`, date);
    const actors = await rows<{ action: string; actor_user_id: string | null }>(
      demo.orgId,
      sql`select action, actor_user_id from audit_log where action like 'invoice.%'`,
    );
    expect(actors.length).toBeGreaterThan(5);
    expect(actors.every((a) => a.actor_user_id === null)).toBe(true);
    const before = await snapshotOf(demo.orgId);
    const again = await seedDemoBilling(database, { orgId: demo.orgId }, clock, LIMITS);
    expect(again).toEqual({ runsCreated: 0, invoicesIssued: 0 });
    expect(await snapshotOf(demo.orgId)).toEqual(before);
  });
});
