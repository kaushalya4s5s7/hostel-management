import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { assignBed, checkIn, transferResident } from "@/server/allocation";
import { createAdjustment, voidInvoice } from "@/server/billing";
import { runJobs } from "@/server/jobs";
import { withTenant } from "@/server/db/tenant";
import { sql } from "drizzle-orm";
import {
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  LIMITS,
  newResident,
  placeStay,
  runCycle,
} from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  adhoc,
  allocationsOf,
  assertPaymentInvariants,
  duesOf,
  invoiceMoney,
  pay,
  paymentCounts,
  payDeps,
  payResident,
  paySite,
  type PaySite,
} from "../support/payments";

/**
 * The billing seams of payments (payments-and-ledger-01, AC7): a void with live allocations is
 * `HAS_PAYMENTS`; a credit or adjustment that lowers a paid invoice releases the excess (newest
 * allocation first) and applies it again at once; a paid invoice gets no late fee; the amount due
 * is total + live adjustments - live allocations.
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

const adjust = (s: PaySite, invoiceId: string, amountPaise: number) =>
  createAdjustment(
    s.org.ownerCtx,
    {
      invoiceId,
      lineKind: "rent",
      amountPaise,
      reason: "Agreed with the resident",
      idempotencyKey: randomUUID(),
    } as never,
    payDeps(),
  );

describe("billing seams (AC7)", () => {
  // AC7
  it("voiding an invoice with a live allocation is HAS_PAYMENTS and changes nothing", async () => {
    const s = await site("seam-void");
    const r = await payResident(s, 0);
    const invoice = await adhoc(s, r.residentId, 1000, "2027-01-01");
    await pay(s, r.residentId, 400);
    const before = await paymentCounts(s.org);
    expect(
      await codeOf(
        voidInvoice(
          s.org.ownerCtx,
          { invoiceId: invoice.invoiceId, reason: "mistake", idempotencyKey: randomUUID() },
          payDeps(),
        ),
      ),
    ).toBe("HAS_PAYMENTS");
    expect(await paymentCounts(s.org)).toEqual(before);
    expect((await invoiceMoney(s.org, invoice.invoiceId)).status).toBe("partially_paid");
  });

  // AC7
  it("a -2,000 adjustment on a paid 9,000 invoice releases 2,000 (newest first) and applies it to the other open invoice", async () => {
    const s = await site("seam-adjust");
    const r = await payResident(s, 0);
    const a = await adhoc(s, r.residentId, 9000, "2027-01-01");
    const b = await adhoc(s, r.residentId, 5000, "2027-02-01");
    const first = await pay(s, r.residentId, 5000, { invoiceIds: [a.invoiceId] });
    const second = await pay(s, r.residentId, 4000, { invoiceIds: [a.invoiceId] });
    expect(await invoiceMoney(s.org, a.invoiceId)).toMatchObject({ status: "paid", due: 0 });

    await adjust(s, a.invoiceId, -200_000);

    expect(await invoiceMoney(s.org, a.invoiceId)).toMatchObject({
      status: "paid",
      adjusted: 700_000,
      allocated: 700_000,
      due: 0,
    });
    expect(await invoiceMoney(s.org, b.invoiceId)).toMatchObject({
      status: "partially_paid",
      allocated: 200_000,
    });
    // The newest allocation (the second payment's) gave 2,000 back; the first is untouched.
    const rows = await allocationsOf(s.org, { invoiceId: a.invoiceId });
    const live = rows.filter((x) => !x.released_at);
    expect(live.map((x) => [x.payment_id, x.amount_paise]).sort()).toEqual(
      [
        [first.paymentId, "500000"],
        [second.paymentId, "200000"],
      ].sort(),
    );
    expect(rows.filter((x) => x.released_at)).toHaveLength(1);
    expect(rows.find((x) => x.released_at)).toMatchObject({
      payment_id: second.paymentId,
      amount_paise: "400000",
    });
    // The credit moved to B; nothing is left over, and the resident's dues are exact.
    expect(await duesOf(s.org, r.residentId)).toBe(300_000);
  });

  // AC7
  it("voiding an adjustment puts the amount due back", async () => {
    const s = await site("seam-void-adjust");
    const r = await payResident(s, 0);
    const a = await adhoc(s, r.residentId, 1000, "2027-01-01");
    await pay(s, r.residentId, 1000);
    const made = await adjust(s, a.invoiceId, 50_000);
    expect(made.status).toBe("applied");
    expect(await invoiceMoney(s.org, a.invoiceId)).toMatchObject({
      status: "partially_paid",
      due: 50_000,
    });
    const adjustment = (await invoicesOf(s.org, r.residentId)).find(
      (i) => i.kind === "adjustment",
    )!;
    await voidInvoice(
      s.org.ownerCtx,
      { invoiceId: adjustment.id, reason: "wrong", idempotencyKey: randomUUID() },
      payDeps(),
    );
    expect(await invoiceMoney(s.org, a.invoiceId)).toMatchObject({ status: "paid", due: 0 });
  });

  // AC7
  it("a transfer's stay credit on a paid invoice releases the credited part to the next invoice", async () => {
    const s = await site("seam-transfer", 4);
    const clock = clockOn("2027-01-01");
    const residentId = await newResident(s.org);
    const key = () => randomUUID();
    const { stayId } = await assignBed(
      s.org.ownerCtx,
      {
        residentId,
        bedId: s.bedIds[0]!,
        startDate: "2027-01-01",
        monthlyRatePaise: 900_000,
        depositPaise: 0,
        billingCycle: "monthly",
        idempotencyKey: key(),
      },
      { database, clock },
    );
    await checkIn(
      s.org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
      { database, clock },
    );
    await runCycle(s.org, s.org.ownerCtx, s.propertyId, "2027-01-01", clock);
    const [january] = await invoicesOf(s.org, residentId);
    await pay(s, residentId, 9000, { receivedOn: "2027-01-01" }, "2027-01-01");
    expect((await invoiceMoney(s.org, january!.id)).status).toBe("paid");

    await transferResident(
      s.org.ownerCtx,
      {
        stayId,
        toBedId: s.bedIds[1]!,
        reason: "Moving to a bigger room",
        newRatePaise: 1_240_000,
        idempotencyKey: key(),
      },
      { database, clock: clockOn("2027-01-16") },
    );
    await runCycle(s.org, s.org.ownerCtx, s.propertyId, "2027-02-01", clockOn("2027-02-01"));
    // January is now asking for 9,000 - 4,645.16 = 4,354.84, all of it paid.
    expect(await invoiceMoney(s.org, january!.id)).toMatchObject({
      status: "paid",
      adjusted: 435_484,
      allocated: 435_484,
      due: 0,
    });
    // The released 4,645.16 went to February's invoice.
    const february = (await invoicesOf(s.org, residentId)).find(
      (i) => i.kind === "cycle" && i.period_start === "2027-02-01",
    )!;
    expect(await invoiceMoney(s.org, february.id)).toMatchObject({
      status: "partially_paid",
      allocated: 464_516,
    });
  });

  // AC7
  it("a paid invoice gets no late fee, and a partly paid one does", async () => {
    const base = await billingSite("seam-late", { beds: 4, graceDays: 5, lateFeeRupees: 200 });
    const staff = await newStaff(base.org, "accountant");
    const s: PaySite = { ...base, accountant: staff.ctx, accountantId: staff.userId };
    sites.push(s);
    const paidOne = await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[0]!,
      from: "2027-02-01",
    });
    const owing = await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[1]!,
      from: "2027-02-01",
    });
    const clock = clockOn("2027-02-01");
    await runCycle(s.org, s.org.ownerCtx, s.propertyId, "2027-02-01", clock);
    await pay(s, paidOne.residentId, 9000, { receivedOn: "2027-02-01" }, "2027-02-01");
    await pay(s, owing.residentId, 4000, { receivedOn: "2027-02-01" }, "2027-02-01");

    const late = clockOn("2027-02-01");
    late.set("2027-02-06T18:30:00.000Z");
    const jobs = await withTenant(
      s.org,
      async (tx) =>
        (
          await tx.execute<{ id: string }>(
            sql`select id from jobs where type = 'billing.late_fee' order by created_at`,
          )
        ).rows,
      database,
    );
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      await runJobs({
        budgetMs: 10_000,
        only: [job.id],
        orgId: s.org.orgId,
        clock: late,
        database,
        limits: LIMITS,
        services: { limits: LIMITS },
      });
    }
    const fees = (await invoicesOf(s.org)).filter((i) => i.adjustment_reason === "late_fee");
    expect(fees).toHaveLength(1);
    const feeOn = (await invoicesOf(s.org)).find((i) => i.id === fees[0]!.adjusts_invoice_id)!;
    expect(feeOn.resident_id).toBe(owing.residentId);
    expect(await invoiceMoney(s.org, feeOn.id)).toMatchObject({
      status: "partially_paid",
      adjusted: 920_000,
    });
  });

  // AC7
  it("amountDue equals total + live adjustments - live allocations", async () => {
    const s = await site("seam-due");
    const r = await payResident(s, 0);
    const a = await adhoc(s, r.residentId, 2000, "2027-01-01");
    await adjust(s, a.invoiceId, -30_000);
    await pay(s, r.residentId, 500);
    const { amountDue } = await import("@/server/billing/balance");
    const due = await withTenant(s.org, (tx) => amountDue(tx, [a.invoiceId]), database);
    expect(due.get(a.invoiceId)).toBe(200_000 - 30_000 - 50_000);
    expect(billDeps().limits.PAGE_SIZE).toBe(20);
  });
});
