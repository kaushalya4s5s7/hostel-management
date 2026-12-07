import { afterAll, describe, expect, it } from "vitest";
import { getOwnPayments, listOwnReceipts } from "@/server/payments/portal";
import { newPortalResident } from "../support/allocation";
import { billDeps, placeStay } from "../support/billing";
import { pool } from "../support/inventory";
import { adhoc, duesOf, pay, paySite } from "../support/payments";

/**
 * Portal dues and receipts (resident-portal-05). Pay online itself, the webhook, idempotency and
 * the foreign-invoice refusal are payments-and-ledger's tests; these cover the portal reads.
 */
afterAll(() => pool.end());

describe("portal dues and receipts", () => {
  // AC9
  it("shows dues equal to the ledger figure, open invoices oldest due first, zero state", async () => {
    const site = await paySite("portal2-dues", 3);
    const me = await newPortalResident(site.org, "Dues");
    await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      residentId: me.residentId,
      from: "2026-12-01",
      depositPaise: 0,
    });
    await adhoc(site, me.residentId, 2000, "2027-02-01");
    await adhoc(site, me.residentId, 1000, "2027-01-01");
    const overview = await getOwnPayments(me.ctx, billDeps());
    expect(overview.duesPaise).toBe(await duesOf(site.org, me.residentId));
    expect(overview.duesPaise).toBe(300_000);
    expect(overview.payable.map((i) => i.dueDate)).toEqual(["2027-01-01", "2027-02-01"]);
    await pay(site, me.residentId, 3000);
    const settled = await getOwnPayments(me.ctx, billDeps());
    expect(settled.duesPaise).toBe(0);
    expect(settled.payable).toEqual([]);
  });

  // AC11
  it("lists only own receipts, newest first, paged, with the paid invoices", async () => {
    const site = await paySite("portal2-rcpt", 4);
    const me = await newPortalResident(site.org, "Mine");
    const other = await newPortalResident(site.org, "Theirs");
    for (const [i, who] of [me, other].entries()) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[i]!,
        residentId: who.residentId,
        from: "2026-12-01",
        depositPaise: 0,
      });
      await adhoc(site, who.residentId, 5000, "2027-01-01");
    }
    const first = await pay(site, me.residentId, 1000, {}, "2026-12-08");
    const second = await pay(site, me.residentId, 1000, {}, "2026-12-09");
    await pay(site, other.residentId, 1000);
    const page = await listOwnReceipts(me.ctx, { page: 1 }, billDeps());
    expect(page.rows.map((r) => r.id)).toEqual([second.paymentId, first.paymentId]);
    expect(page.rows[0]!.invoiceNumbers.length).toBe(1);
    expect(page.total).toBe(2);
    const small = await listOwnReceipts(
      me.ctx,
      { page: 2 },
      { ...billDeps(), limits: { PAGE_SIZE: 1, MAX_PAGE_SIZE: 100 } as never },
    );
    expect(small.rows.map((r) => r.id)).toEqual([first.paymentId]);
  });
});
