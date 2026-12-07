import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { voidInvoice } from "@/server/billing";
import { amountDue } from "@/server/billing/balance";
import { withTenant } from "@/server/db/tenant";
import { listInvoiceAllocations } from "@/server/payments/queries";
import { newPortalResident } from "../support/allocation";
import { auditCount, codeOf, runCycle, clockOn, LIMITS, placeStay } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  adhoc,
  allocationsOf,
  assertPaymentInvariants,
  duesOf,
  invoiceMoney,
  ledgerOfPayment,
  NOW,
  pay,
  paymentCounts,
  paymentsOf,
  payDeps,
  payResident,
  paySite,
  type PaySite,
} from "../support/payments";

/**
 * Offline payments and allocation (payments-and-ledger-01): AC1 the tracer, AC2 partial payments
 * and the order of allocation, AC3 advance credit and its automatic use, AC4 validation and
 * idempotency.
 */
afterAll(() => pool.end());

const sites: PaySite[] = [];
afterEach(async () => {
  for (const site of sites.splice(0)) await assertPaymentInvariants(site.org);
});
async function site(label: string, beds = 6) {
  const created = await paySite(label, beds);
  sites.push(created);
  return created;
}

describe("recordOfflinePayment (AC1)", () => {
  // AC1
  it("a 9,000 cash payment settles a 9,000 cycle invoice: receipt, allocation, ledger, audit, notice", async () => {
    const s = await site("pay-ac1");
    const portal = await newPortalResident(s.org, "Portal");
    await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[0]!,
      residentId: portal.residentId,
      from: "2027-01-01",
    });
    const clock = clockOn("2027-01-01");
    await runCycle(s.org, s.org.ownerCtx, s.propertyId, "2027-01-01", clock);
    const [invoice] = (await withTenant(
      s.org,
      async (tx) =>
        (await tx.execute<{ id: string; status: string }>(sql`select id, status from invoices`))
          .rows,
      database,
    )) as { id: string; status: string }[];
    expect(invoice!.status).toBe("issued");

    const paid = await pay(s, portal.residentId, 9000, { receivedOn: "2027-01-01" }, "2027-01-01");
    expect(paid).toMatchObject({
      receiptNumber: "RCT-000001",
      amountPaise: 900_000,
      existing: false,
    });

    const [payment] = await paymentsOf(s.org, portal.residentId);
    expect(payment).toMatchObject({
      status: "succeeded",
      method: "cash",
      receipt_number: "RCT-000001",
      received_on: "2027-01-01",
      recorded_by: s.accountantId,
    });
    expect(payment!.snapshot).toMatchObject({
      number: "RCT-000001",
      amountPaise: 900_000,
      method: "cash",
      receivedOn: "2027-01-01",
      creditPaise: 0,
      resident: { phoneMasked: expect.stringMatching(/^••••\d{4}$/) },
      property: { name: expect.any(String), address: "1 Test Road" },
      allocations: [{ invoiceId: invoice!.id, amountPaise: 900_000 }],
    });

    const allocations = await allocationsOf(s.org, { invoiceId: invoice!.id });
    expect(allocations.map((a) => [a.payment_id, a.amount_paise, a.released_at])).toEqual([
      [payment!.id, "900000", null],
    ]);
    const money = await invoiceMoney(s.org, invoice!.id);
    expect([money.status, money.due]).toEqual(["paid", 0]);
    await withTenant(
      s.org,
      async (tx) => {
        expect((await amountDue(tx, [invoice!.id])).get(invoice!.id)).toBe(0);
      },
      database,
    );

    const ledger = await ledgerOfPayment(s.org, payment!.id);
    expect(ledger.map((e) => [e.type, e.account, e.amount_paise])).toEqual([
      ["payment", "cash_clearing", "900000"],
      ["payment", "receivable", "-900000"],
    ]);
    expect(await duesOf(s.org, portal.residentId)).toBe(0);
    expect(await auditCount(s.org, "payment.recorded")).toBe(1);
    const notices = await withTenant(
      s.org,
      async (tx) =>
        (
          await tx.execute<{ kind: string; title: string; link: string }>(
            sql`select kind, title, link from notifications where user_id = ${portal.userId}`,
          )
        ).rows,
      database,
    );
    expect(notices).toEqual([
      {
        kind: "payment",
        title: "Payment received: RCT-000001",
        link: `/portal/payments/${payment!.id}`,
      },
    ]);
    // The invoice page lists the allocation.
    const listed = await withTenant(
      s.org,
      (tx) => listInvoiceAllocations(tx, invoice!.id),
      database,
    );
    expect(listed).toMatchObject([{ receiptNumber: "RCT-000001", amountPaise: 900_000 }]);
  });
});

describe("allocation (AC2)", () => {
  // AC2
  it("7,000 pays January in full and 2,000 of February; invoiceIds puts February first", async () => {
    const s = await site("pay-ac2");
    const first = await payResident(s, 0);
    const jan = await adhoc(s, first.residentId, 5000, "2027-01-01");
    const feb = await adhoc(s, first.residentId, 9000, "2027-02-01");

    await pay(s, first.residentId, 7000);
    expect(await invoiceMoney(s.org, jan.invoiceId)).toMatchObject({ status: "paid", due: 0 });
    expect(await invoiceMoney(s.org, feb.invoiceId)).toMatchObject({
      status: "partially_paid",
      due: 700_000,
    });
    expect(await duesOf(s.org, first.residentId)).toBe(700_000);

    const second = await payResident(s, 1);
    const janB = await adhoc(s, second.residentId, 5000, "2027-01-01");
    const febB = await adhoc(s, second.residentId, 9000, "2027-02-01");
    const picked = await pay(s, second.residentId, 7000, { invoiceIds: [febB.invoiceId] });
    expect(await invoiceMoney(s.org, febB.invoiceId)).toMatchObject({
      status: "partially_paid",
      allocated: 700_000,
    });
    expect(await invoiceMoney(s.org, janB.invoiceId)).toMatchObject({ status: "issued" });
    const rows = await paymentsOf(s.org);
    expect(rows.map((r) => r.receipt_number)).toEqual(["RCT-000001", "RCT-000002"]);
    expect(picked.receiptNumber).toBe("RCT-000002");
  });

  // AC2
  it("an adjustment is never allocated to", async () => {
    const s = await site("pay-adj");
    const r = await payResident(s, 0);
    const a = await adhoc(s, r.residentId, 1000, "2027-01-01");
    await pay(s, r.residentId, 1000);
    expect((await invoiceMoney(s.org, a.invoiceId)).status).toBe("paid");
    const rows = await withTenant(
      s.org,
      async (tx) =>
        (
          await tx.execute<{ n: string }>(
            sql`select count(*)::text n from payment_allocations pa
                 join invoices i on i.id = pa.invoice_id where i.kind = 'adjustment'`,
          )
        ).rows,
      database,
    );
    expect(rows[0]!.n).toBe("0");
  });
});

describe("advance credit (AC3)", () => {
  // AC3
  it("20,000 against 9,000 due leaves 11,000 credit that the next cycle run and an ad-hoc invoice use", async () => {
    const s = await site("pay-ac3");
    // The stay starts with January, so the run's first invoice is that month's only.
    const r = await payResident(s, 0, "2027-01-01");
    await adhoc(s, r.residentId, 9000, "2026-12-20");
    const paid = await pay(s, r.residentId, 20_000);
    expect(await duesOf(s.org, r.residentId)).toBe(-1_100_000);
    const [payment] = await paymentsOf(s.org, r.residentId);
    expect(payment!.snapshot).toMatchObject({ creditPaise: 1_100_000 });

    const clock = clockOn("2027-01-01");
    await runCycle(s.org, s.org.ownerCtx, s.propertyId, "2027-01-01", clock);
    const cycle = await withTenant(
      s.org,
      async (tx) =>
        (
          await tx.execute<{ id: string; status: string; total: string }>(
            sql`select id, status, total_paise::text total from invoices where kind = 'cycle'`,
          )
        ).rows[0]!,
      database,
    );
    expect(cycle).toMatchObject({ status: "paid", total: "900000" });
    const fromCredit = await allocationsOf(s.org, { invoiceId: cycle.id });
    expect(fromCredit.map((a) => [a.payment_id, a.amount_paise])).toEqual([
      [paid.paymentId, "900000"],
    ]);
    // 20,000 - 9,000 - 9,000 = 2,000 of credit.
    expect(await duesOf(s.org, r.residentId)).toBe(-200_000);

    const oneOff = await adhoc(s, r.residentId, 1500, "2027-01-20", "2027-01-05");
    expect(await invoiceMoney(s.org, oneOff.invoiceId)).toMatchObject({ status: "paid", due: 0 });
    expect(await duesOf(s.org, r.residentId)).toBe(-50_000);
  });

  // AC3
  it("credit received in one property is not applied to the resident's invoice in another", async () => {
    const s = await site("pay-ac3-cross");
    // The first stay has ended (a transfer to the other property): the money stays where it came.
    const r = await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[0]!,
      from: "2026-12-01",
      to: "2026-12-05",
    });
    await pay(s, r.residentId, 3000);
    const { addProperty } = await import("../support/billing");
    const second = await addProperty(s, "BIL2");
    await placeStay(s.org, {
      propertyId: second.propertyId,
      bedId: second.bedIds[0]!,
      residentId: r.residentId,
      from: "2026-12-05",
    });
    const { issueAdhocInvoice } = await import("@/server/billing");
    const issued = await issueAdhocInvoice(
      s.org.ownerCtx,
      {
        residentId: r.residentId,
        propertyId: second.propertyId,
        dueDate: "2027-01-01",
        lines: [{ kind: "fee", description: "Other site", amountPaise: 100_000 }],
        idempotencyKey: randomUUID(),
      },
      payDeps(),
    );
    expect(await invoiceMoney(s.org, issued.invoiceId)).toMatchObject({
      status: "issued",
      allocated: 0,
    });
  });
});

describe("validation and idempotency (AC4)", () => {
  // AC4
  it("rejects bad input with VALIDATION_FAILED and foreign or void invoices with NOT_FOUND", async () => {
    const s = await site("pay-ac4");
    const r = await payResident(s, 0);
    const other = await payResident(s, 1);
    const mine = await adhoc(s, r.residentId, 1000, "2027-01-01");
    const theirs = await adhoc(s, other.residentId, 1000, "2027-01-01");
    const gone = await adhoc(s, r.residentId, 500, "2027-01-01");
    await voidInvoice(
      s.org.ownerCtx,
      { invoiceId: gone.invoiceId, reason: "mistake", idempotencyKey: randomUUID() },
      payDeps(),
    );
    const before = await paymentCounts(s.org);

    const attempt = (extra: Record<string, unknown>) => codeOf(pay(s, r.residentId, 10, extra));
    expect(await attempt({ amountPaise: 0 })).toBe("VALIDATION_FAILED");
    expect(await attempt({ amountPaise: 1_000_000_000_001 })).toBe("VALIDATION_FAILED");
    expect(await attempt({ receivedOn: "2026-12-11" })).toBe("VALIDATION_FAILED");
    expect(await attempt({ method: "bank_transfer" })).toBe("VALIDATION_FAILED");
    expect(await attempt({ method: "upi_offline", reference: "" })).toBe("VALIDATION_FAILED");
    expect(await attempt({ note: "x".repeat(501) })).toBe("VALIDATION_FAILED");
    expect(await attempt({ invoiceIds: Array.from({ length: 21 }, () => randomUUID()) })).toBe(
      "VALIDATION_FAILED",
    );
    const stayless = (await import("../support/allocation")).newResident;
    const nobody = await stayless(s.org);
    expect(await codeOf(pay(s, nobody, 10))).toBe("VALIDATION_FAILED");
    // The resident has a stay at the property, but not at this other one.
    expect(await attempt({ invoiceIds: [theirs.invoiceId] })).toBe("NOT_FOUND");
    expect(await attempt({ invoiceIds: [gone.invoiceId] })).toBe("NOT_FOUND");
    expect(await attempt({ invoiceIds: [mine.invoiceId] })).toBe("ok");
    expect((await paymentCounts(s.org)).payments).toBe(String(Number(before.payments) + 1));
  });

  // AC4
  it("a retry with the same key, even with another amount, returns the first payment and writes nothing", async () => {
    const s = await site("pay-ac4-retry");
    const r = await payResident(s, 0);
    await adhoc(s, r.residentId, 9000, "2027-01-01");
    const key = randomUUID();
    const first = await pay(s, r.residentId, 4000, { idempotencyKey: key });
    const counts = await paymentCounts(s.org);
    const again = await pay(s, r.residentId, 5000, { idempotencyKey: key });
    expect(again).toMatchObject({
      paymentId: first.paymentId,
      amountPaise: 400_000,
      existing: true,
    });
    expect(await paymentCounts(s.org)).toEqual(counts);
  });

  // AC4
  it("a resident is refused (FORBIDDEN) and a scope miss is NOT_FOUND", async () => {
    const s = await site("pay-ac4-roles");
    const r = await payResident(s, 0);
    const portal = await newPortalResident(s.org);
    const { recordOfflinePayment } = await import("@/server/payments/record");
    expect(
      await codeOf(
        recordOfflinePayment(
          portal.ctx,
          {
            residentId: r.residentId,
            amountPaise: 100,
            method: "cash",
            receivedOn: NOW,
            idempotencyKey: randomUUID(),
          },
          payDeps(),
        ),
      ),
    ).toBe("FORBIDDEN");
    const scoped = await newStaff(s.org, "accountant", []);
    expect(
      await codeOf(
        recordOfflinePayment(
          scoped.ctx,
          {
            residentId: r.residentId,
            propertyId: s.propertyId,
            amountPaise: 100,
            method: "cash",
            receivedOn: NOW,
            idempotencyKey: randomUUID(),
          },
          payDeps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(LIMITS.PAGE_SIZE).toBe(20);
  });
});
