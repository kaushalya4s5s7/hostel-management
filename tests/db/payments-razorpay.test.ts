import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createRazorpayProvider } from "@/server/adapters/payments/razorpay";
import { hmacHex } from "@/server/adapters/payments/signature";
import { withTenant } from "@/server/db/tenant";
import { handleWebhook } from "@/server/payments/online";
import { auditCount } from "../support/billing";
import { database, pool } from "../support/inventory";
import {
  assertPaymentInvariants,
  invoiceMoney,
  paymentsOf,
  payDeps,
  pendingOnline,
} from "../support/payments";

/**
 * Razorpay test mode through the same state machine (payments-and-ledger-04, AC17): recorded
 * fixtures signed with a test secret drive success, failure, a late capture, a reversal and an
 * unrelated event, as in AC13 to AC15. The adapter never reaches the network here.
 */
afterAll(() => pool.end());

const SECRET = "razorpay-test-webhook-secret-0123456789abcdef";
const provider = createRazorpayProvider({
  keyId: "rzp_test_x",
  keySecret: "x",
  webhookSecret: SECRET,
});

type Fixture = Awaited<ReturnType<typeof pendingOnline>>;

/** A fixture for this payment, signed, with a fresh (or given) event id. */
function send(f: Fixture, name: string, eventId = `evt_${randomUUID()}`, amount = 900_000) {
  const text = readFileSync(`tests/fixtures/razorpay/${name}.json`, "utf8")
    .replaceAll('"{{AMOUNT}}"', String(amount))
    .replaceAll("{{ORG_ID}}", f.site.org.orgId)
    .replaceAll("{{PAYMENT_ID}}", f.started.paymentId)
    // The provider's payment id is unique across the whole database: one per test payment.
    .replaceAll("pay_PLACEHOLDER01", `pay_${f.started.paymentId}`);
  const raw = new TextEncoder().encode(text);
  return handleWebhook(
    raw,
    new Headers({
      "x-razorpay-signature": hmacHex(SECRET, raw),
      "x-razorpay-event-id": eventId,
    }),
    {
      provider,
      database,
      clock: payDeps().clock,
      log: { info: () => undefined, warn: () => undefined },
    },
  );
}

const eventCount = async (f: Fixture) =>
  withTenant(
    f.site.org,
    async (tx) =>
      Number(
        (await tx.execute<{ n: string }>(sql`select count(*)::text as n from payment_events`))
          .rows[0]!.n,
      ),
    database,
  );

describe("Razorpay fixtures drive the state machine (AC17)", () => {
  // AC17
  it("payment_link.paid succeeds the payment once; the same event again is a duplicate; a second confirming event is no_change", async () => {
    const f = await pendingOnline("rzp-paid");
    expect(await send(f, "payment_link.paid", "evt_paid_1")).toEqual({
      httpStatus: 200,
      status: "applied",
    });
    expect(await send(f, "payment_link.paid", "evt_paid_1")).toEqual({
      httpStatus: 200,
      status: "duplicate",
    });
    expect((await send(f, "payment_link.paid")).status).toBe("no_change");
    const [payment] = await paymentsOf(f.site.org);
    expect(payment).toMatchObject({ status: "succeeded", receipt_number: "RCT-000001" });
    expect(await invoiceMoney(f.site.org, f.invoice.invoiceId)).toMatchObject({ status: "paid" });
    expect(await auditCount(f.site.org, "payment.succeeded")).toBe(1);
    expect(await eventCount(f)).toBe(2);
    await assertPaymentInvariants(f.site.org);
  });

  // AC17
  it("a different amount stays pending and is flagged; expiry fails the payment; a late paid event is captured", async () => {
    const f = await pendingOnline("rzp-late");
    expect((await send(f, "payment_link.paid", undefined, 800_000)).status).toBe("no_change");
    expect((await paymentsOf(f.site.org))[0]!.status).toBe("pending");
    expect((await send(f, "payment_link.expired")).status).toBe("applied");
    expect(await paymentsOf(f.site.org)).toMatchObject([
      { status: "failed", failure_code: "EXPIRED" },
    ]);
    expect((await send(f, "payment_link.paid")).status).toBe("applied");
    expect((await paymentsOf(f.site.org))[0]!.status).toBe("succeeded");
    await assertPaymentInvariants(f.site.org);
  });

  // AC17
  it("payment.failed (ours) fails it, another tenant's and an unrelated event are ignored, refund.processed reverses it", async () => {
    const f = await pendingOnline("rzp-misc");
    expect((await send(f, "payment.failed.foreign")).status).toBe("ignored");
    expect((await send(f, "unrelated")).status).toBe("ignored");
    expect(await eventCount(f)).toBe(0);
    expect((await send(f, "payment.failed")).status).toBe("applied");
    expect((await paymentsOf(f.site.org))[0]).toMatchObject({
      status: "failed",
      failure_code: "BAD_REQUEST_ERROR",
    });
    await send(f, "payment_link.paid");
    expect((await send(f, "refund.processed")).status).toBe("applied");
    expect((await paymentsOf(f.site.org))[0]!.status).toBe("reversed");
    expect(await invoiceMoney(f.site.org, f.invoice.invoiceId)).toMatchObject({ status: "issued" });
    await assertPaymentInvariants(f.site.org);
  });

  // AC17
  it("a bad signature is refused with 401", async () => {
    const f = await pendingOnline("rzp-sig");
    const raw = new TextEncoder().encode("{}");
    const result = await handleWebhook(
      raw,
      new Headers({ "x-razorpay-signature": "nope", "x-razorpay-event-id": "evt_1" }),
      { provider, database, log: { info: () => undefined, warn: () => undefined } },
    );
    expect(result.httpStatus).toBe(401);
    expect(await eventCount(f)).toBe(0);
  });
});
