import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { newPortalResident } from "../support/allocation";
import { auditCount, codeOf, placeStay } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import { reversePayment } from "@/server/payments/reverse";
import { withTenant } from "@/server/db/tenant";
import { sql } from "drizzle-orm";
import {
  adhoc,
  allocationsOf,
  assertPaymentInvariants,
  duesOf,
  invoiceMoney,
  ledgerOfPayment,
  pay,
  paymentCounts,
  paymentsOf,
  payDeps,
  plantOnlinePayment,
  paySite,
  type PaySite,
} from "../support/payments";

/**
 * Reversal of a payment (payments-and-ledger-02, AC9; spec F9.3): the payment and its receipt
 * stay, the ledger gets one reversing transaction, every allocation is released wherever the
 * money went, and the dues come back exactly.
 */
afterAll(() => pool.end());

const sites: PaySite[] = [];
afterEach(async () => {
  for (const site of sites.splice(0)) await assertPaymentInvariants(site.org);
});
async function site(label: string) {
  const created = await paySite(label, 4);
  sites.push(created);
  return created;
}

const reverse = (
  s: PaySite,
  paymentId: string,
  reason = "Entered by mistake",
  ctx = s.accountant,
) => reversePayment(ctx, { paymentId, reason }, payDeps());

describe("reversePayment (AC9)", () => {
  // AC9
  it("reverses a cash payment: status, one reversing ledger transaction, released allocations, audit and notice", async () => {
    const s = await site("rev-main");
    const portal = await newPortalResident(s.org, "Reversed");
    await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[0]!,
      residentId: portal.residentId,
      from: "2026-12-01",
    });
    const a = await adhoc(s, portal.residentId, 9000, "2027-01-01");
    const b = await adhoc(s, portal.residentId, 9000, "2027-02-01");
    const duesBefore = await duesOf(s.org, portal.residentId);
    // 20,000 pays A in full, B in full and leaves 2,000 as credit: it was spent on a later invoice.
    const paid = await pay(s, portal.residentId, 20_000);
    expect(await invoiceMoney(s.org, b.invoiceId)).toMatchObject({ status: "paid" });

    const result = await reverse(s, paid.paymentId);
    expect(result).toEqual({ paymentId: paid.paymentId, receiptNumber: "RCT-000001" });

    const [payment] = await paymentsOf(s.org, portal.residentId);
    expect(payment).toMatchObject({
      status: "reversed",
      receipt_number: "RCT-000001",
      reverse_reason: "Entered by mistake",
    });
    expect(payment!.reversed_at).not.toBeNull();
    const ledger = await ledgerOfPayment(s.org, paid.paymentId);
    const reversal = ledger.filter((e) => e.type === "reversal");
    expect(reversal.map((e) => [e.account, e.amount_paise]).sort()).toEqual(
      [
        ["cash_clearing", "-2000000"],
        ["receivable", "2000000"],
      ].sort(),
    );
    expect(new Set(reversal.map((e) => e.transaction_id)).size).toBe(1);
    expect(reversal[0]!.reverses).toBe(payment!.ledger_transaction_id);

    const live = (await allocationsOf(s.org, { paymentId: paid.paymentId })).filter(
      (x) => !x.released_at,
    );
    expect(live).toEqual([]);
    for (const invoice of [a, b]) {
      expect(await invoiceMoney(s.org, invoice.invoiceId)).toMatchObject({
        status: "issued",
        due: 900_000,
        allocated: 0,
      });
    }
    expect(await duesOf(s.org, portal.residentId)).toBe(duesBefore);
    expect(await auditCount(s.org, "payment.reversed")).toBe(1);
    const notices = await withTenant(
      s.org,
      async (tx) =>
        (
          await tx.execute<{ title: string }>(
            sql`select title from notifications where user_id = ${portal.userId} order by created_at`,
          )
        ).rows.map((r) => r.title),
      database,
    );
    expect(notices).toEqual(["Payment received: RCT-000001", "Payment reversed: RCT-000001"]);
  });

  // AC9
  it("refuses a second reversal, an online payment and a missing reason, and writes nothing", async () => {
    const s = await site("rev-refuse");
    const r = (await import("../support/payments")).payResident;
    const resident = await r(s, 0);
    await adhoc(s, resident.residentId, 500, "2027-01-01");
    const cash = await pay(s, resident.residentId, 500);
    await reverse(s, cash.paymentId);
    const other = await r(s, 1);
    await adhoc(s, other.residentId, 400, "2027-01-01");
    const online = await plantOnlinePayment(s, other.residentId, 400);
    const fresh = await pay(s, resident.residentId, 100);
    const before = await paymentCounts(s.org);
    expect(await codeOf(reverse(s, cash.paymentId))).toBe("ALREADY_REVERSED");
    expect(await codeOf(reverse(s, online))).toBe("INVALID_TRANSITION");
    expect(await codeOf(reverse(s, fresh.paymentId, ""))).toBe("VALIDATION_FAILED");
    expect(await codeOf(reverse(s, fresh.paymentId, "x".repeat(501)))).toBe("VALIDATION_FAILED");
    expect(await paymentCounts(s.org)).toEqual(before);
  });

  // AC9
  it("an owner may reverse and an admin may not; a scope miss and a foreign id are NOT_FOUND", async () => {
    const s = await site("rev-roles");
    const { payResident } = await import("../support/payments");
    const resident = await payResident(s, 0);
    const paid = await pay(s, resident.residentId, 100);
    const admin = await newStaff(s.org, "admin");
    const scoped = await newStaff(s.org, "accountant", []);
    expect(await codeOf(reverse(s, paid.paymentId, "x", admin.ctx))).toBe("FORBIDDEN");
    expect(await codeOf(reverse(s, paid.paymentId, "x", scoped.ctx))).toBe("NOT_FOUND");
    expect(await codeOf(reverse(s, randomUUID()))).toBe("NOT_FOUND");
    expect(await codeOf(reverse(s, paid.paymentId, "Owner decision", s.org.ownerCtx))).toBe("ok");
  });
});
