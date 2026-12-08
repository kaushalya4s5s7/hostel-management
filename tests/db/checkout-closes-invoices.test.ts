import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  approveSettlement,
  confirmExit,
  prepareSettlement,
  settlementForStay,
  submitSettlement,
} from "@/server/settlement";
import { codeOf, database, pool } from "../support/inventory";
import {
  assertSettlementInvariants,
  at,
  ITEMS,
  key,
  leaver,
  settleSite,
  settlementsOfStay,
  type SettleSite,
} from "../support/settlement";

/**
 * Approval closes the invoices its dues offset covers (review-round-1 AC15, ADR-033, TD182): the
 * offset is written as allocations sourced from the settlement, so an invoice paid out of the
 * deposit, and a deposit invoice nobody paid, stop asking for money and leave the overdue lists.
 */
afterAll(() => pool.end());

const EXIT = "2027-02-01";
let site: SettleSite;
beforeAll(async () => {
  site = await settleSite("closeinv");
});

type InvoiceRow = { kind: string; status: string; due: number; fromSettlement: number };

/** The resident's payable invoices: status, amount due and what a settlement allocated. */
async function invoicesOf(residentId: string): Promise<InvoiceRow[]> {
  const { rows } = await withTenant(
    site.org,
    (tx) =>
      tx.execute<{ kind: string; status: string; due: string; from_settlement: string }>(sql`
        select i.kind, i.status,
               (i.total_paise
                 + coalesce((select sum(a.total_paise) from invoices a
                              where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                                and a.status <> 'void'), 0)
                 - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                              where pa.invoice_id = i.id and pa.org_id = i.org_id
                                and pa.released_at is null), 0))::text as due,
               coalesce((select sum(pa.amount_paise) from payment_allocations pa
                          where pa.invoice_id = i.id and pa.org_id = i.org_id
                            and pa.released_at is null and pa.settlement_id is not null
                            and pa.payment_id is null), 0)::text as from_settlement
          from invoices i
         where i.org_id = ${site.org.orgId}::uuid and i.resident_id = ${residentId}::uuid
           and i.kind in ('cycle', 'adhoc', 'deposit') and i.status <> 'void'
         order by i.kind, i.number`),
    database,
  );
  return rows.map((row) => ({
    kind: row.kind,
    status: row.status,
    due: Number(row.due),
    fromSettlement: Number(row.from_settlement),
  }));
}

/** A leaver taken through exit, an inspection with no deductions, submission and approval. */
async function approved(options: Parameters<typeof leaver>[1]) {
  const who = await leaver(site, options);
  await confirmExit(
    site.warden.ctx,
    { stayId: who.stayId, keysReturned: true, idempotencyKey: key() },
    at(EXIT),
  );
  await prepareSettlement(
    site.warden.ctx,
    { stayId: who.stayId, inspection: { items: ITEMS }, deductions: [] },
    at(EXIT),
  );
  const [row] = await settlementsOfStay(site.org, who.stayId);
  await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
  const before = (await settlementForStay(site.warden.ctx, { stayId: who.stayId }, at(EXIT)))!;
  const openBefore = await invoicesOf(who.residentId);
  await approveSettlement(
    site.org.ownerCtx,
    { settlementId: row!.id, expectedRefundablePaise: before.figures.R },
    at(EXIT),
  );
  const after = (await settlementForStay(site.warden.ctx, { stayId: who.stayId }, at(EXIT)))!;
  return { ...who, settlementId: row!.id, before, after, openBefore };
}

const sum = (rows: InvoiceRow[], pick: (row: InvoiceRow) => number) =>
  rows.reduce((total, row) => total + pick(row), 0);

describe("approval closes the invoices the dues offset covers (AC15)", () => {
  // AC15: the reviewers' case. The deposit invoice nobody paid stops asking for money.
  it("an unpaid deposit invoice is closed by the settlement and is no longer due", async () => {
    const { residentId, after, openBefore } = await approved({ deposit: 9_000, paidRupees: 9_000 });
    expect(openBefore.find((row) => row.kind === "deposit")).toMatchObject({
      status: "issued",
      due: 900_000,
    });
    expect(after.figures).toMatchObject({ H: 900_000, O: 900_000, R: 0, U: 0 });

    const invoices = await invoicesOf(residentId);
    expect(invoices.find((row) => row.kind === "deposit")).toEqual({
      kind: "deposit",
      status: "paid",
      due: 0,
      fromSettlement: 900_000,
    });
    expect(sum(invoices, (row) => row.due)).toBe(0);
    // The breakdown by payment does not count the settlement's allocation as money received.
    expect(after.paid).toEqual({
      depositPaid: 0,
      unpaidDepositCancelled: 900_000,
      duesOffsetFromPaid: 0,
    });
    await assertSettlementInvariants(site.org);
  });

  // AC15: rent paid out of a deposit the resident did pay.
  it("an unpaid charge paid out of the deposit ends paid, by the settlement", async () => {
    const { residentId, after } = await approved({ deposit: 10_000, unpaidRupees: 3_000 });
    expect(after.figures).toMatchObject({ O: 300_000, R: 700_000, U: 0 });
    const invoices = await invoicesOf(residentId);
    expect(invoices.find((row) => row.kind === "adhoc")).toEqual({
      kind: "adhoc",
      status: "paid",
      due: 0,
      fromSettlement: 300_000,
    });
    expect(sum(invoices, (row) => row.due)).toBe(0);
    expect(sum(invoices, (row) => row.fromSettlement)).toBe(after.figures.O);
    expect(after.paid).toEqual({
      depositPaid: 1_000_000,
      unpaidDepositCancelled: 0,
      duesOffsetFromPaid: 300_000,
    });
    await assertSettlementInvariants(site.org);
  });

  // AC15: the deposit does not cover everything. What stays due on the invoices is exactly the
  // dues the settlement left owed, and the unpaid deposit invoice is the first one closed.
  it("nothing paid at all: the deposit invoice is closed first and the rest stays due", async () => {
    const { residentId, after } = await approved({ deposit: 9_000, paidRupees: 0 });
    expect(after.figures.O).toBe(900_000);
    expect(after.figures.U).toBeGreaterThan(0);
    const invoices = await invoicesOf(residentId);
    expect(invoices.find((row) => row.kind === "deposit")).toMatchObject({
      status: "paid",
      due: 0,
      fromSettlement: 900_000,
    });
    expect(sum(invoices, (row) => row.due)).toBe(after.figures.U);
    expect(sum(invoices, (row) => row.fromSettlement)).toBe(after.figures.O);
    await assertSettlementInvariants(site.org);
  });

  // AC15: an allocation comes from a payment or from a settlement, never both and never neither.
  it("refuses an allocation with no source or with two", async () => {
    const { residentId, settlementId } = await approved({ deposit: 10_000, unpaidRupees: 1_000 });
    const insert = (payment: string | null, settlement: string | null) =>
      withTenant(
        site.org,
        async (tx) => {
          const { rows } = await tx.execute<{ id: string }>(sql`
            select id from invoices
             where org_id = ${site.org.orgId}::uuid and resident_id = ${residentId}::uuid limit 1`);
          await tx.execute(sql`
            insert into payment_allocations (org_id, payment_id, settlement_id, invoice_id, amount_paise)
            values (${site.org.orgId}::uuid, ${payment}::uuid, ${settlement}::uuid,
                    ${rows[0]!.id}::uuid, 100)`);
        },
        database,
      );
    await expect(insert(null, null)).rejects.toThrow();
    const { rows: payments } = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ id: string }>(sql`
          select id from payments where org_id = ${site.org.orgId}::uuid
             and resident_id = ${residentId}::uuid limit 1`),
      database,
    );
    await expect(insert(payments[0]!.id, settlementId)).rejects.toThrow();
  });

  // AC15: a settlement approved twice changes nothing the second time.
  it("is written once: a second approval is refused and adds no allocation", async () => {
    const { residentId, settlementId, after } = await approved({
      deposit: 10_000,
      unpaidRupees: 2_000,
    });
    expect(
      await codeOf(
        approveSettlement(
          site.org.ownerCtx,
          { settlementId, expectedRefundablePaise: after.figures.R },
          at(EXIT),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    const invoices = await invoicesOf(residentId);
    expect(sum(invoices, (row) => row.fromSettlement)).toBe(200_000);
  });
});
