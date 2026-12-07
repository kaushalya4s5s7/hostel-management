import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRazorpayProvider } from "@/server/adapters/payments/razorpay";
import { hmacHex } from "@/server/adapters/payments/signature";
import {
  createSimulatedProvider,
  signSimulated,
  SIMULATED_SIGNATURE_HEADER,
} from "@/server/adapters/payments/simulated";
import type { PaymentProvider, ProviderSettlementRow } from "@/server/adapters/payments/types";

/**
 * One contract suite for every payment provider (payments-and-ledger-03 and 04, AC11; ADR-009): a
 * checkout carries what it should, a webhook is verified in constant time on the raw bytes, events
 * parse to the normalised kinds, and settlements come back normalised. Recorded fixtures and an
 * injected `fetch`: no network.
 */
const SECRET = "contract-secret-0123456789abcdef-0123456789";
const orgId = randomUUID();
const paymentId = randomUUID();
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** A Razorpay fixture with its placeholders filled in, as the bytes Razorpay would send. */
function fixture(name: string, extra: Record<string, string> = {}): Uint8Array {
  const values: Record<string, string> = {
    "{{ORG_ID}}": orgId,
    "{{PAYMENT_ID}}": paymentId,
    ...extra,
  };
  let text = readFileSync(`tests/fixtures/razorpay/${name}.json`, "utf8");
  text = text.replaceAll('"{{AMOUNT}}"', "900000").replaceAll('"{{NET}}"', "882000");
  for (const [key, value] of Object.entries(values)) text = text.replaceAll(key, value);
  return new TextEncoder().encode(text);
}

interface Entry {
  name: string;
  make: (calls: { url: string; init?: RequestInit }[]) => PaymentProvider;
  headers: (raw: Uint8Array, secret?: string) => Headers;
  badSignature: () => Headers;
  success: () => Uint8Array;
  failure: () => Uint8Array;
  reversal: () => Uint8Array;
  settlements: ProviderSettlementRow[];
  range: { from: string; to: string };
  emptyRange: { from: string; to: string };
}

const simulatedEvent = (type: string, extra: Record<string, unknown> = {}) =>
  bytes({
    id: `evt_${randomUUID()}`,
    type,
    orgId,
    paymentId,
    orderId: `sim_order_${paymentId}`,
    providerPaymentId: `pay_${paymentId}`,
    amountPaise: 900_000,
    ...extra,
  });

const RZP_SECRET = SECRET;
const razorpayHeaders = (raw: Uint8Array, secret = RZP_SECRET) =>
  new Headers({
    "x-razorpay-signature": hmacHex(secret, raw),
    "x-razorpay-event-id": `evt_${randomUUID()}`,
  });

export const PROVIDERS: Entry[] = [
  {
    name: "simulated",
    make: () =>
      createSimulatedProvider({
        secret: SECRET,
        settleable: async () => [
          { orgId, providerPaymentId: "pay_1", amountPaise: 900_000, succeededOn: "2026-12-01" },
        ],
      }),
    headers: (raw, secret = SECRET) =>
      new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(secret, raw) }),
    badSignature: () => new Headers({ [SIMULATED_SIGNATURE_HEADER]: "abc" }),
    success: () => simulatedEvent("payment.succeeded"),
    failure: () =>
      simulatedEvent("payment.failed", {
        providerPaymentId: null,
        amountPaise: null,
        reasonCode: "DECLINED",
      }),
    reversal: () => simulatedEvent("payment.reversed"),
    settlements: [
      {
        settlementRef: "SIMSET-2026-12-03",
        providerPaymentId: "pay_1",
        grossPaise: 900_000,
        feePaise: 15_254,
        taxPaise: 2_746,
        netPaise: 882_000,
        settledOn: "2026-12-03",
        notesOrgId: orgId,
      },
    ],
    range: { from: "2026-12-01", to: "2026-12-31" },
    emptyRange: { from: "2027-01-01", to: "2027-01-31" },
  },
  {
    name: "razorpay",
    make: (calls) =>
      createRazorpayProvider({
        keyId: "rzp_test_contract",
        keySecret: "key-secret",
        webhookSecret: RZP_SECRET,
        fetch: (async (url: string, init?: RequestInit) => {
          calls.push({ url: String(url), init });
          const body = String(url).includes("/settlements/recon/")
            ? readFileSync("tests/fixtures/razorpay/settlements.recon.json", "utf8")
                .replaceAll('"{{AMOUNT}}"', "900000")
                .replaceAll('"{{NET}}"', "882000")
                .replaceAll("{{ORG_ID}}", orgId)
                .replaceAll("{{PAYMENT_ID}}", paymentId)
            : readFileSync("tests/fixtures/razorpay/payment_link.created.json", "utf8");
          // Only 8 December 2026 has rows; the other days of a range are empty.
          const empty =
            String(url).includes("/settlements/recon/") && !String(url).includes("day=8&");
          return new Response(empty ? JSON.stringify({ items: [], count: 0 }) : body, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      }),
    headers: razorpayHeaders,
    badSignature: () =>
      new Headers({ "x-razorpay-signature": "abc", "x-razorpay-event-id": "evt_x" }),
    success: () => fixture("payment_link.paid"),
    failure: () => fixture("payment_link.expired"),
    reversal: () => fixture("refund.processed"),
    settlements: [
      {
        settlementRef: "setl_PLACEHOLDER01",
        providerPaymentId: "pay_PLACEHOLDER01",
        grossPaise: 900_000,
        feePaise: 200,
        taxPaise: 36,
        netPaise: 882_000,
        settledOn: "2026-12-08",
        notesOrgId: orgId,
      },
      {
        settlementRef: "setl_PLACEHOLDER01",
        providerPaymentId: "pay_PLACEHOLDER02",
        grossPaise: 100_000,
        feePaise: 1_695,
        taxPaise: 305,
        netPaise: 98_000,
        settledOn: "2026-12-08",
        notesOrgId: null,
      },
    ],
    range: { from: "2026-12-07", to: "2026-12-09" },
    emptyRange: { from: "2027-01-01", to: "2027-01-02" },
  },
];

describe.each(PROVIDERS)("payment provider contract: $name (AC11)", (entry) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const provider = entry.make(calls);

  // AC11
  it("createCheckout returns an order id and a URL, carrying the organisation, payment, amount and expiry", async () => {
    const expiresAt = new Date("2026-12-10T10:00:00Z");
    const before = calls.length;
    const checkout = await provider.createCheckout({
      orgId,
      paymentId,
      amountPaise: 900_000,
      description: "Hostel dues",
      returnUrl: `http://localhost:3000/portal/payments/${paymentId}`,
      expiresAt,
    });
    expect(checkout.providerOrderId.length).toBeGreaterThan(0);
    expect(checkout.checkoutUrl.length).toBeGreaterThan(0);
    if (provider.name === "simulated") expect(checkout.checkoutUrl).toContain(paymentId);
    if (provider.name === "razorpay") {
      const call = calls[before]!;
      expect(call.url).toBe("https://api.razorpay.com/v1/payment_links");
      const sent = JSON.parse(String(call.init!.body)) as Record<string, unknown>;
      expect(sent).toMatchObject({
        amount: 900_000,
        currency: "INR",
        reference_id: paymentId,
        expire_by: expiresAt.getTime() / 1000,
        callback_url: `http://localhost:3000/portal/payments/${paymentId}`,
        callback_method: "get",
        notes: { org_id: orgId, payment_id: paymentId },
      });
      // No customer and no notify: Razorpay must not email or SMS the resident.
      expect(Object.keys(sent)).not.toContain("customer");
      expect(Object.keys(sent)).not.toContain("notify");
      expect(JSON.stringify(sent)).not.toMatch(/email|contact/);
      const auth = new Headers(call.init!.headers).get("authorization");
      expect(auth).toBe(`Basic ${Buffer.from("rzp_test_contract:key-secret").toString("base64")}`);
    }
  });

  // AC11
  it("verifyWebhook accepts a correctly signed body and rejects a tampered byte, a wrong secret and a missing header", () => {
    const raw = entry.success();
    const headers = entry.headers(raw);
    expect(provider.verifyWebhook(raw, headers)).toBe(true);
    const tampered = new Uint8Array(raw);
    tampered[tampered.length - 3] = tampered[tampered.length - 3]! ^ 1;
    expect(provider.verifyWebhook(tampered, headers)).toBe(false);
    expect(provider.verifyWebhook(raw, entry.headers(raw, `${SECRET}x`))).toBe(false);
    expect(provider.verifyWebhook(raw, new Headers())).toBe(false);
    expect(provider.verifyWebhook(raw, entry.badSignature())).toBe(false);
  });

  // AC11
  it("parseEvent maps success, failure and reversal to the normalised kinds with ids and amounts", () => {
    const success = entry.success();
    const parsed = provider.parseEvent(success, entry.headers(success));
    expect(parsed).toMatchObject({ kind: "succeeded", orgId, paymentId, amountPaise: 900_000 });
    expect(parsed.providerPaymentId).toBeTruthy();
    const failure = entry.failure();
    expect(provider.parseEvent(failure, entry.headers(failure))).toMatchObject({
      kind: "failed",
      orgId,
      paymentId,
    });
    const reversal = entry.reversal();
    expect(provider.parseEvent(reversal, entry.headers(reversal))).toMatchObject({
      kind: "reversed",
      orgId,
      paymentId,
    });
    const junk = new TextEncoder().encode("not json");
    expect(() => provider.parseEvent(junk, entry.headers(junk))).toThrow();
  });

  // AC11
  it("fetchSettlements returns normalised rows", async () => {
    expect(await provider.fetchSettlements(entry.range)).toEqual(entry.settlements);
    expect(await provider.fetchSettlements(entry.emptyRange)).toEqual([]);
  });
});

describe("razorpay events beyond the contract (AC11, AC17)", () => {
  const provider = PROVIDERS[1]!.make([]);
  const headers = (raw: Uint8Array) => PROVIDERS[1]!.headers(raw);
  const parse = (name: string) => {
    const raw = fixture(name);
    return provider.parseEvent(raw, headers(raw));
  };

  // AC17
  it("maps cancelled links to failed, our payment.failed to failed, another tenant's to ignored, and the rest to ignored", () => {
    expect(parse("payment_link.cancelled")).toMatchObject({
      kind: "failed",
      reasonCode: "CANCELLED",
    });
    expect(parse("payment_link.expired")).toMatchObject({ kind: "failed", reasonCode: "EXPIRED" });
    expect(parse("payment.failed")).toMatchObject({
      kind: "failed",
      reasonCode: "BAD_REQUEST_ERROR",
      orgId,
      paymentId,
    });
    expect(parse("payment.failed.foreign")).toMatchObject({ kind: "ignored", orgId: null });
    expect(parse("unrelated")).toMatchObject({ kind: "ignored" });
  });

  // AC17
  it("never copies a payer's email, phone or UPI id into the event", () => {
    for (const name of ["payment_link.paid", "payment.failed", "refund.processed"]) {
      const text = JSON.stringify(parse(name));
      expect(text).not.toMatch(/invalid|placeholder@upi|\+91/);
    }
  });

  // AC17
  it("needs the event id header", () => {
    const raw = fixture("payment_link.paid");
    expect(() => provider.parseEvent(raw, new Headers())).toThrow();
  });
});
