import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { refundFromPayments } from "@/lib/settlement";
import { withTenant } from "@/server/db/tenant";
import { prepareSettlement, settlementForStay } from "@/server/settlement";
import { database, pool } from "../support/inventory";
import { at, ITEMS, leaver, settleSite, type SettleSite } from "../support/settlement";

/**
 * The settlement shows the deposit invoiced and the deposit paid as two figures
 * (review-round-1 AC5): an invoiced deposit is a liability at once (ADR-028), so "invoiced" alone
 * would read as money held when none was received.
 */
afterAll(() => pool.end());

const NOW = "2027-01-20";
let site: SettleSite;
beforeAll(async () => {
  site = await settleSite("deppaid");
});

const view = async (stayId: string) =>
  (await settlementForStay(site.warden.ctx, { stayId }, at(NOW)))!;

/** What payments were allocated to the resident's deposit invoices, straight from the tables. */
async function allocatedToDeposit(residentId: string): Promise<number> {
  const { rows } = await withTenant(
    site.org,
    (tx) =>
      tx.execute<{ paid: string }>(sql`
        select coalesce(sum(a.amount_paise), 0)::text as paid
          from payment_allocations a
          join invoices i on i.id = a.invoice_id and i.org_id = a.org_id
         where i.org_id = ${site.org.orgId}::uuid and i.resident_id = ${residentId}::uuid
           and i.kind = 'deposit' and a.released_at is null`),
    database,
  );
  return Number(rows[0]!.paid);
}

async function prepared(options: Parameters<typeof leaver>[1]) {
  const who = await leaver(site, options);
  await prepareSettlement(
    site.warden.ctx,
    { stayId: who.stayId, inspection: { items: ITEMS, notes: "Nothing to note" }, deductions: [] },
    at(NOW),
  );
  return who;
}

describe("deposit invoiced and deposit paid (AC5)", () => {
  // AC5: the reviewers' case. Nothing was collected, so nothing is refundable.
  it("an unpaid 9,000 deposit: invoiced 9,000, paid 0, offset 9,000, refundable 0", async () => {
    const { stayId, residentId } = await prepared({ deposit: 9_000, paidRupees: 0 });
    const settlement = await view(stayId);
    expect(settlement.figures).toMatchObject({ H: 900_000, O: 900_000, R: 0 });
    expect(settlement.depositPaidPaise).toBe(0);
    // AC14: read by payment, the unpaid invoice is cancelled and no dues are offset.
    expect(settlement.paid).toEqual({
      depositPaid: 0,
      unpaidDepositCancelled: 900_000,
      duesOffsetFromPaid: 0,
    });
    expect(
      refundFromPayments({
        depositPaid: await allocatedToDeposit(residentId),
        otherDues: 0,
        deductions: [],
      }),
    ).toBe(settlement.figures.R);
  });

  // AC5
  it("a deposit paid in full: paid equals invoiced", async () => {
    const { stayId } = await prepared({ deposit: 9_000 });
    const settlement = await view(stayId);
    expect(settlement.figures).toMatchObject({ H: 900_000, O: 0, R: 900_000 });
    expect(settlement.depositPaidPaise).toBe(900_000);
    expect(settlement.paid).toEqual({
      depositPaid: 900_000,
      unpaidDepositCancelled: 0,
      duesOffsetFromPaid: 0,
    });
  });

  // AC5: a part payment. What reached the deposit invoice is what counts as paid.
  it("a part payment: paid is what was allocated to the deposit invoice", async () => {
    const { stayId, residentId } = await prepared({ deposit: 9_000, paidRupees: 13_000 });
    const settlement = await view(stayId);
    const allocated = await allocatedToDeposit(residentId);
    expect(allocated).toBeGreaterThan(0);
    expect(allocated).toBeLessThan(900_000);
    expect(settlement.depositPaidPaise).toBe(allocated);
    // The unpaid part is in dues, so the offset cancels exactly that part.
    expect(settlement.figures.R).toBe(allocated);
    // AC14: the refund worked out from the payment rows alone is the ledger's figure.
    expect(settlement.paid).toEqual({
      depositPaid: allocated,
      unpaidDepositCancelled: 900_000 - allocated,
      duesOffsetFromPaid: 0,
    });
    expect(refundFromPayments({ depositPaid: allocated, otherDues: 0, deductions: [] })).toBe(
      settlement.figures.R,
    );
  });
});
