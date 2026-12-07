import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  addProperty,
  assertBillingInvariants,
  auditCount,
  billingSite,
  clockOn,
  invoicesOf,
  ledgerOf,
  linesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";

/**
 * The tracer (billing-02, AC6): a monthly cycle run for a property, end to end on real Postgres.
 * Every checked-in resident gets exactly one cycle invoice (a full month as rent, a mid-month
 * arrival as a proration), a first stay also a deposit invoice, numbers are gap-free, every
 * invoice has its ledger transaction and audit row, and holds, arrivals, cancelled stays and
 * other properties' stays get nothing.
 */
afterAll(() => pool.end());

let site: Site;
const ctx = () => site.org.ownerCtx;

let a: { stayId: string; residentId: string };
let b: { stayId: string; residentId: string };

beforeAll(async () => {
  site = await billingSite("run", { beds: 8 });
  const [bed1, bed2, bed3, bed4, bed5] = site.bedIds;
  // A: checked in before 1 Jan (billed for December by the December run first).
  a = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: bed1!,
    from: "2026-12-01",
    ratePaise: 900_000,
    depositPaise: 1_000_000,
  });
  // The December run bills A for December and issues A's deposit invoice.
  await runCycle(site.org, ctx(), site.propertyId, "2026-12-01", clockOn("2026-12-01"));
  // B arrives on 12 Jan; a hold, an expected arrival and a cancelled stay get nothing.
  b = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: bed2!,
    from: "2027-01-12",
    ratePaise: 900_000,
    depositPaise: 500_000,
  });
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: bed3!,
    from: "2027-01-05",
    kind: "hold",
  });
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: bed4!,
    from: "2027-01-20",
    expected: true,
  });
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: bed5!,
    from: "2027-01-02",
    status: "cancelled",
  });
});

describe("the 1 January run (AC6)", () => {
  let runId: string;

  beforeAll(async () => {
    // Run on 15 Jan, after B arrived, for the period that began on 1 Jan.
    const started = await runCycle(
      site.org,
      ctx(),
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-15"),
    );
    runId = started.runId;
  });

  // AC6
  it("ends completed with its counts and total", async () => {
    const [run] = (
      await withTenant(
        site.org,
        (tx) =>
          tx.execute<{
            status: string;
            pass: number;
            residents_examined: number;
            invoices_issued: number;
            total_paise: string;
            job_id: string;
            finished_at: Date | null;
          }>(sql`select status, pass, residents_examined, invoices_issued, total_paise::text,
                        job_id, finished_at from cycle_runs where id = ${runId}`),
        database,
      )
    ).rows;
    expect(run).toMatchObject({
      status: "completed",
      pass: 1,
      residents_examined: 2,
      invoices_issued: 3,
    });
    // A's rent 9,000.00 + B's proration 5,806.45 + B's deposit 5,000.00.
    expect(run!.total_paise).toBe("1980645");
    expect(run!.finished_at).not.toBeNull();
  });

  // AC6
  it("issues one cycle invoice per resident: A's full month as rent, B's 12 Jan to 1 Feb as a 20-of-31-days proration", async () => {
    const cycle = (await invoicesOf(site.org)).filter(
      (i) => i.kind === "cycle" && i.period_start === "2027-01-01",
    );
    expect(cycle.map((i) => i.resident_id).sort()).toEqual([a.residentId, b.residentId].sort());

    const forA = cycle.find((i) => i.resident_id === a.residentId)!;
    const linesA = await linesOf(site.org, forA.id);
    expect(
      linesA.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to, l.stay_id]),
    ).toEqual([["rent", "900000", "2027-01-01", "2027-02-01", a.stayId]]);
    expect(forA.total_paise).toBe("900000");

    const forB = cycle.find((i) => i.resident_id === b.residentId)!;
    const linesB = await linesOf(site.org, forB.id);
    expect(linesB.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to])).toEqual([
      ["proration", "580645", "2027-01-12", "2027-02-01"],
    ]);
    expect(linesB[0]!.description).toBe("Rent, 12 Jan 2027 – 31 Jan 2027 (20 of 31 days)");
    expect(forB.total_paise).toBe("580645");
  });

  // AC6
  it("issues a deposit invoice once per stay chain, at its first billing", async () => {
    const deposits = (await invoicesOf(site.org)).filter((i) => i.kind === "deposit");
    expect(deposits.map((i) => [i.stay_id, i.total_paise]).sort()).toEqual(
      [
        [a.stayId, "1000000"],
        [b.stayId, "500000"],
      ].sort(),
    );
    const [depositLine] = await linesOf(site.org, deposits.find((i) => i.stay_id === b.stayId)!.id);
    expect([depositLine!.kind, depositLine!.amount_paise]).toEqual(["deposit", "500000"]);
  });

  // AC6
  it("numbers every invoice INV-000001… without gaps", async () => {
    const numbers = (await invoicesOf(site.org)).map((i) => i.number);
    expect(numbers).toEqual(["INV-000001", "INV-000002", "INV-000003", "INV-000004", "INV-000005"]);
    await assertBillingInvariants(site.org);
  });

  // AC6
  it("dates the invoice: due on the later of the period start and the issue date", async () => {
    const cycle = (await invoicesOf(site.org)).filter((i) => i.period_start === "2027-01-01");
    for (const invoice of cycle) {
      // Issued on 15 Jan (property time zone), after the period began: due the day it is issued.
      expect(invoice.issue_date).toBe("2027-01-15");
      expect(invoice.due_date).toBe("2027-01-15");
    }
    const december = (await invoicesOf(site.org, a.residentId)).find(
      (i) => i.period_start === "2026-12-01",
    )!;
    // Issued on 1 Dec for the period starting 1 Dec: due on the period start.
    expect([december.issue_date, december.due_date]).toEqual(["2026-12-01", "2026-12-01"]);
  });

  // AC6
  it("snapshots what the PDF shows: names, masked phone, bed, lines, dates and the policy", async () => {
    const forB = (await invoicesOf(site.org, b.residentId)).find((i) => i.kind === "cycle")!;
    const snapshot = forB.snapshot as {
      organization: { name: string };
      property: { name: string; address: string };
      resident: { name: string; phoneMasked: string };
      beds: { room: string; bed: string }[];
      lines: { description: string; amountPaise: number }[];
      issueDate: string;
      dueDate: string;
      totalPaise: number;
      lateFee: unknown;
      number: string;
    };
    expect(snapshot.organization.name).toContain("run PG");
    expect(snapshot.property).toEqual({ name: "Alloc BIL1", address: "1 Test Road" });
    expect(snapshot.resident.name).toMatch(/^Resident \d+$/);
    expect(snapshot.resident.phoneMasked).toMatch(/^••••\d{4}$/);
    expect(JSON.stringify(snapshot)).not.toMatch(/\+91\d{6,}|91\d{9}/);
    expect(snapshot.beds).toHaveLength(1);
    expect(snapshot.beds[0]!.room).toMatch(/^R\d+$/);
    expect(snapshot.lines).toHaveLength(1);
    expect(snapshot.totalPaise).toBe(580_645);
    expect([snapshot.issueDate, snapshot.dueDate, snapshot.number]).toEqual([
      "2027-01-15",
      "2027-01-15",
      forB.number,
    ]);
    // No late fee policy on this property.
    expect(snapshot.lateFee).toBeNull();
  });

  // AC6
  it("posts one ledger transaction per invoice, summing to zero, with the spec's accounts", async () => {
    const invoices = await invoicesOf(site.org);
    for (const invoice of invoices) {
      const entries = await ledgerOf(site.org, invoice.id);
      expect(new Set(entries.map((e) => e.transaction_id)).size).toBe(1);
      expect(entries.reduce((sum, e) => sum + Number(e.amount_paise), 0)).toBe(0);
      const by = Object.fromEntries(entries.map((e) => [e.account, e.amount_paise]));
      const total = invoice.total_paise;
      if (invoice.kind === "deposit") {
        expect(entries.map((e) => e.type)).toEqual(["deposit", "deposit"]);
        expect(by).toEqual({ receivable: total, deposit_liability: `-${total}` });
      } else {
        expect(entries.map((e) => e.type)).toEqual(["charge", "charge"]);
        expect(by).toEqual({ receivable: total, revenue_rent: `-${total}` });
      }
    }
  });

  // AC6
  it("audits each invoice once with the starter and their role, and each run start once", async () => {
    expect(await auditCount(site.org, "invoice.issued")).toBe(5);
    expect(await auditCount(site.org, "cycle_run.started")).toBe(2);
    const rows = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{
          actor_user_id: string;
          actor_role: string;
          entity_type: string;
          property_id: string;
        }>(
          sql`select actor_user_id, actor_role, entity_type, property_id from audit_log
               where action = 'invoice.issued'`,
        ),
      database,
    );
    for (const row of rows.rows) {
      expect(row).toMatchObject({
        actor_user_id: site.org.ownerId,
        actor_role: "owner",
        entity_type: "invoice",
        property_id: site.propertyId,
      });
    }
  });

  // AC6
  it("gives nothing to holds, expected arrivals, cancelled stays or another property's stays", async () => {
    const all = await invoicesOf(site.org);
    expect(new Set(all.map((i) => i.resident_id))).toEqual(new Set([a.residentId, b.residentId]));
  });
});

describe("another property is not billed (AC6)", () => {
  it("leaves a stay in another property out of this property's run", async () => {
    const other = await billingSite("runother", { beds: 3 });
    const second = await billingSite("runother2", { beds: 3 });
    const mine = await placeStay(other.org, {
      propertyId: other.propertyId,
      bedId: other.bedIds[0]!,
      from: "2027-01-01",
    });
    // A stay of the same organisation in a second property.
    const annexe = await addProperty(other, "BIL2");
    const elsewhere = await placeStay(other.org, {
      propertyId: annexe.propertyId,
      bedId: annexe.bedIds[0]!,
      from: "2027-01-01",
    });
    await runCycle(
      other.org,
      other.org.ownerCtx,
      other.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const invoices = await invoicesOf(other.org);
    expect(invoices.map((i) => i.resident_id)).toEqual([mine.residentId]);
    expect(invoices.map((i) => i.resident_id)).not.toContain(elsewhere.residentId);
    // The second organisation is untouched.
    expect(await invoicesOf(second.org)).toEqual([]);
    await assertBillingInvariants(other.org);
  });

  // AC6: a run with no billable stays completes with nothing.
  it("completes a property with no billable stays with zero invoices", async () => {
    const empty = await billingSite("runempty", { beds: 2 });
    const started = await runCycle(
      empty.org,
      empty.org.ownerCtx,
      empty.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const run = await withTenant(
      empty.org,
      (tx) =>
        tx.execute<{ status: string; invoices_issued: number; residents_examined: number }>(
          sql`select status, invoices_issued, residents_examined from cycle_runs where id = ${started.runId}`,
        ),
      database,
    );
    expect(run.rows[0]).toEqual({ status: "completed", invoices_issued: 0, residents_examined: 0 });
  });

  // AC6: an accountant starts the run, and is the actor.
  it("records an accountant as the actor of the invoices of the run they started", async () => {
    const acc = await billingSite("runacc", { beds: 2 });
    const accountant = await newStaff(acc.org, "accountant", "all");
    await placeStay(acc.org, {
      propertyId: acc.propertyId,
      bedId: acc.bedIds[0]!,
      from: "2027-01-01",
    });
    await runCycle(acc.org, accountant.ctx, acc.propertyId, "2027-01-01", clockOn("2027-01-01"));
    const [invoice] = await invoicesOf(acc.org);
    expect([invoice!.created_by, invoice!.created_role]).toEqual([accountant.userId, "accountant"]);
  });
});
