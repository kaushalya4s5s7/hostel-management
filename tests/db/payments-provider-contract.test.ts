import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createSimulatedProvider,
  signSimulated,
  SIMULATED_SIGNATURE_HEADER,
} from "@/server/adapters/payments/simulated";
import type { PaymentProvider } from "@/server/adapters/payments/types";

/**
 * One contract suite for every payment provider (payments-and-ledger-03, AC11; ADR-009): a
 * checkout carries what it should, a webhook is verified in constant time on the raw bytes, events
 * parse to the normalised kinds, and settlements come back normalised. No network. Ticket 04
 * adds `razorpay` as one more entry.
 */
const SECRET = "contract-secret-0123456789abcdef-0123456789";
const orgId = randomUUID();
const paymentId = randomUUID();

interface Entry {
  name: string;
  make: () => PaymentProvider;
  sign: (raw: Uint8Array) => Headers;
  success: () => Uint8Array;
  failure: () => Uint8Array;
  reversal: () => Uint8Array;
  settleable: boolean;
}

const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const simulatedEvent = (type: string, extra: Record<string, unknown> = {}) =>
  body({
    id: `evt_${randomUUID()}`,
    type,
    orgId,
    paymentId,
    orderId: `sim_order_${paymentId}`,
    providerPaymentId: `pay_${paymentId}`,
    amountPaise: 900_000,
    ...extra,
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
    sign: (raw) => new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(SECRET, raw) }),
    success: () => simulatedEvent("payment.succeeded"),
    failure: () =>
      simulatedEvent("payment.failed", {
        providerPaymentId: null,
        amountPaise: null,
        reasonCode: "DECLINED",
      }),
    reversal: () => simulatedEvent("payment.reversed"),
    settleable: true,
  },
];

describe.each(PROVIDERS)("payment provider contract: $name (AC11)", (entry) => {
  const provider = entry.make();

  // AC11
  it("createCheckout returns an order id and a URL", async () => {
    const checkout = await provider.createCheckout({
      orgId,
      paymentId,
      amountPaise: 900_000,
      description: "Hostel dues",
      returnUrl: `http://localhost:3000/portal/payments/${paymentId}`,
      expiresAt: new Date("2026-12-10T10:00:00Z"),
    });
    expect(checkout.providerOrderId.length).toBeGreaterThan(0);
    expect(checkout.checkoutUrl).toContain(paymentId);
  });

  // AC11
  it("verifyWebhook accepts a correctly signed body and rejects a tampered byte, a wrong secret and a missing header", () => {
    const raw = entry.success();
    expect(provider.verifyWebhook(raw, entry.sign(raw))).toBe(true);
    const tampered = new Uint8Array(raw);
    tampered[tampered.length - 3] = tampered[tampered.length - 3]! ^ 1;
    expect(provider.verifyWebhook(tampered, entry.sign(raw))).toBe(false);
    const other = createSimulatedProvider({ secret: `${SECRET}x` });
    if (provider.name === "simulated") {
      expect(other.verifyWebhook(raw, entry.sign(raw))).toBe(false);
    }
    expect(provider.verifyWebhook(raw, new Headers())).toBe(false);
    expect(provider.verifyWebhook(raw, new Headers({ [SIMULATED_SIGNATURE_HEADER]: "abc" }))).toBe(
      false,
    );
  });

  // AC11
  it("parseEvent maps success, failure and reversal to the normalised kinds with ids and amounts", () => {
    const success = provider.parseEvent(entry.success(), new Headers());
    expect(success).toMatchObject({
      kind: "succeeded",
      orgId,
      paymentId,
      amountPaise: 900_000,
    });
    expect(success.providerPaymentId).toBeTruthy();
    expect(provider.parseEvent(entry.failure(), new Headers()).kind).toBe("failed");
    expect(provider.parseEvent(entry.reversal(), new Headers()).kind).toBe("reversed");
    expect(() => provider.parseEvent(body({ nonsense: true }), new Headers())).toThrow();
    expect(() =>
      provider.parseEvent(new TextEncoder().encode("not json"), new Headers()),
    ).toThrow();
  });

  // AC11
  it("fetchSettlements returns normalised rows", async () => {
    if (!entry.settleable) return;
    const rows = await provider.fetchSettlements({ from: "2026-12-01", to: "2026-12-31" });
    expect(rows).toEqual([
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
    ]);
    expect(await provider.fetchSettlements({ from: "2027-01-01", to: "2027-01-31" })).toEqual([]);
  });
});
