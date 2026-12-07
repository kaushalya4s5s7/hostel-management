import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { signSimulated, SIMULATED_SIGNATURE_HEADER } from "@/server/adapters/payments/simulated";
import { createAdjustment, voidInvoice } from "@/server/billing";
import { reviewPaymentProof } from "@/server/payments/claims";
import { handleWebhook, startOnlinePayment } from "@/server/payments/online";
import { reversePayment } from "@/server/payments/reverse";
import { syncProviderSettlements } from "@/server/payments/settlements";
import { newPortalResident } from "../support/allocation";
import { billingSite, clockOn, invoicesOf, LIMITS, placeStay, runCycle } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  adhoc,
  assertPaymentInvariants,
  duesOf,
  invoiceMoney,
  pay,
  payDeps,
  paymentsOf,
  type PaySite,
} from "../support/payments";
import { claim, claimFixtureFor, uploadProof } from "../support/payments-claims";
import { FAKE_SECRET, fakeProvider } from "../support/payments-provider";

/**
 * A scripted month (payments-and-ledger-06, AC22; F9 AC "the ledger agrees with invoices and
 * receipts"): a run, payments, a partial, an advance, an adjustment, a void, a reversal, an online
 * success, a duplicate event, a claim and a settlement, through the real services, with the
 * invariants asserted after every step.
 */
afterAll(() => pool.end());

describe("a month of payments (AC22)", () => {
  it("keeps the ledger, invoices, allocations and receipts in agreement after every step", async () => {
    const base = await billingSite("month", { beds: 6, graceDays: 5, lateFeeRupees: 200 });
    const staff = await newStaff(base.org, "accountant");
    const site: PaySite = { ...base, accountant: staff.ctx, accountantId: staff.userId };
    const org = site.org;
    const check = async () => assertPaymentInvariants(org);

    const alice = await newPortalResident(org, "Alice");
    const bala = await newPortalResident(org, "Bala");
    for (const [index, who] of [alice, bala].entries()) {
      await placeStay(org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[index]!,
        residentId: who.residentId,
        from: "2027-01-01",
        depositPaise: index === 0 ? 500_000 : 0,
      });
    }
    const clock = clockOn("2027-01-01");
    const deps = { ...payDeps("2027-01-05"), provider: fakeProvider() };

    await runCycle(org, org.ownerCtx, site.propertyId, "2027-01-01", clock);
    await check();

    // A one-off invoice that is voided before anything is paid on it.
    const oneOff = await adhoc(site, alice.residentId, 300, "2027-01-20", "2027-01-05");
    await check();
    await voidInvoice(
      org.ownerCtx,
      { invoiceId: oneOff.invoiceId, reason: "Wrong", idempotencyKey: randomUUID() },
      deps,
    );
    await check();

    // A partial and an advance.
    await pay(site, alice.residentId, 4000, { receivedOn: "2027-01-02" }, "2027-01-05");
    await check();
    await pay(site, bala.residentId, 15_000, { receivedOn: "2027-01-02" }, "2027-01-05");
    await check();
    expect(await duesOf(org, bala.residentId)).toBe(-600_000);

    // An adjustment.
    const [aliceCycle] = (await invoicesOf(org, alice.residentId)).filter(
      (i) => i.kind === "cycle",
    );
    await createAdjustment(
      org.ownerCtx,
      {
        invoiceId: aliceCycle!.id,
        lineKind: "rent",
        amountPaise: -100_000,
        reason: "Agreed",
        idempotencyKey: randomUUID(),
      },
      deps,
    );
    await check();
    // A payment reversed, with the credit spent elsewhere.
    const mistaken = await pay(
      site,
      alice.residentId,
      1000,
      { receivedOn: "2027-01-03" },
      "2027-01-05",
    );
    await check();
    await reversePayment(
      site.accountant,
      { paymentId: mistaken.paymentId, reason: "Bounced" },
      deps,
    );
    await check();

    // An online payment: start, the signed event, the same event again.
    const started = await startOnlinePayment(
      alice.ctx,
      { amountPaise: 100_000, idempotencyKey: randomUUID() },
      { ...deps, limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 }, baseUrl: "http://x" },
    );
    await check();
    const raw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_month_1",
        type: "payment.succeeded",
        orgId: org.orgId,
        paymentId: started.paymentId,
        orderId: `fake_order_${started.paymentId}`,
        providerPaymentId: `pay_${started.paymentId}`,
        amountPaise: 100_000,
      }),
    );
    const send = () =>
      handleWebhook(
        raw,
        new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(FAKE_SECRET, raw) }),
        {
          provider: deps.provider,
          database,
          clock: deps.clock,
          log: { info: () => undefined, warn: () => undefined },
        },
      );
    expect((await send()).status).toBe("applied");
    await check();
    expect((await send()).status).toBe("duplicate");
    await check();

    // A claim, accepted.
    const f = await claimFixtureFor(site, alice);
    const doc = await uploadProof(site, alice.ctx, f.local);
    const submitted = await claim(f, doc, { amountPaise: 50_000, paidOn: "2026-12-09" });
    await check();
    await reviewPaymentProof(
      site.accountant,
      { paymentId: submitted.paymentId, decision: "accept" },
      deps,
    );
    await check();

    // A settlement for the online payment.
    deps.provider.settlements = [
      {
        settlementRef: "month_1",
        providerPaymentId: `pay_${started.paymentId}`,
        grossPaise: 100_000,
        feePaise: 1_700,
        taxPaise: 300,
        netPaise: 98_000,
        settledOn: "2027-01-05",
        notesOrgId: org.orgId,
      },
    ];
    expect(
      await syncProviderSettlements(
        site.accountant,
        { from: "2027-01-03", to: "2027-01-05" },
        deps,
      ),
    ).toEqual({ stored: 1, matched: 1, skipped: 0 });
    await check();

    const rows = await paymentsOf(org);
    expect(
      rows
        .filter((r) => r.receipt_number)
        .map((r) => r.status)
        .sort(),
    ).toEqual(["reversed", "succeeded", "succeeded", "succeeded", "succeeded"]);
    expect((await invoiceMoney(org, aliceCycle!.id)).status).toMatch(/paid|partially_paid/);
    expect(clock.now().getTime()).toBeGreaterThan(0);
  });
});
