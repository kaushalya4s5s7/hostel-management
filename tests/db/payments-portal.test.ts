import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { getOwnPayment, getOwnPayments } from "@/server/payments/portal";
import { newPortalResident } from "../support/allocation";
import { billDeps, codeOf, placeStay } from "../support/billing";
import { pool } from "../support/inventory";
import { adhoc, assertPaymentInvariants, pay, paySite } from "../support/payments";

/**
 * The resident's Payments page data (payments-and-ledger-02, AC28; F15, own records): dues,
 * credit and deposit held; only their own payments; another resident's payment is `NOT_FOUND`;
 * no other resident's name in anything they read.
 */
afterAll(() => pool.end());

describe("a resident's own payments (AC28)", () => {
  // AC28
  it("shows dues, credit and deposit held and lists only their own payments", async () => {
    const site = await paySite("portal-pay", 4);
    const me = await newPortalResident(site.org, "Mine");
    const other = await newPortalResident(site.org, "Theirs");
    for (const [index, who] of [me, other].entries()) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[index]!,
        residentId: who.residentId,
        from: "2026-12-01",
        depositPaise: index === 0 ? 500_000 : 0,
      });
    }
    await adhoc(site, me.residentId, 3000, "2027-01-01");
    await adhoc(site, other.residentId, 3000, "2027-01-01");
    const mine = await pay(site, me.residentId, 1000);
    const theirs = await pay(site, other.residentId, 2000);

    const overview = await getOwnPayments(me.ctx, billDeps());
    expect(overview).toMatchObject({ duesPaise: 200_000, creditPaise: 0 });
    expect(overview.payments.map((p) => p.id)).toEqual([mine.paymentId]);
    expect(overview.payments[0]).toMatchObject({
      receiptNumber: mine.receiptNumber,
      method: "cash",
      status: "succeeded",
      amountPaise: 100_000,
      proofStatus: null,
      reviewNote: null,
    });

    // An advance shows as credit.
    await pay(site, me.residentId, 5000);
    const after = await getOwnPayments(me.ctx, billDeps());
    expect(after).toMatchObject({ duesPaise: 0, creditPaise: 300_000 });

    const detail = await getOwnPayment(me.ctx, { paymentId: mine.paymentId }, billDeps());
    expect(detail.snapshot?.resident.name).toContain("Mine");
    // Another resident's payment is NOT_FOUND, like an unknown id.
    expect(await codeOf(getOwnPayment(me.ctx, { paymentId: theirs.paymentId }, billDeps()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getOwnPayment(me.ctx, { paymentId: randomUUID() }, billDeps()))).toBe(
      "NOT_FOUND",
    );
    // No other resident's name in anything they can read.
    const text = JSON.stringify([after, detail]);
    expect(text).not.toContain("Theirs");
    // Staff can't use the portal reads.
    expect(await codeOf(getOwnPayments(site.accountant, billDeps()))).toBe("FORBIDDEN");
    await assertPaymentInvariants(site.org);
  });
});
