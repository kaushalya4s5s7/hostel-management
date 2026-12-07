import { z } from "zod";
import { hmacHex, signatureMatches } from "./signature";
import type {
  Checkout,
  CheckoutRequest,
  PaymentProvider,
  ProviderEvent,
  ProviderSettlementRow,
} from "./types";

/** The header the simulated provider signs its events with. */
export const SIMULATED_SIGNATURE_HEADER = "x-simulated-signature";

const eventSchema = z.strictObject({
  id: z.string().min(1).max(100),
  type: z.enum(["payment.succeeded", "payment.failed", "payment.reversed"]),
  orgId: z.uuid(),
  paymentId: z.uuid(),
  orderId: z.string().max(100),
  providerPaymentId: z.string().max(100).nullable(),
  amountPaise: z.number().int().positive().nullable(),
  reasonCode: z.string().max(40).nullable().optional(),
});

export type SimulatedEventBody = z.input<typeof eventSchema>;

/** What the simulated provider needs from the outside: its secret and a settlement source. */
export interface SimulatedConfig {
  secret: string;
  /**
   * The organisation's succeeded simulated payments the settlement rows derive from (the caller
   * reads them: the adapter has no database). Defaults to none.
   */
  settleable?: (range: { from: string; to: string }) => Promise<SimulatedSettleable[]>;
}

export interface SimulatedSettleable {
  orgId: string;
  providerPaymentId: string;
  amountPaise: number;
  /** The date the payment succeeded (the settlement is two days later). */
  succeededOn: string;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Signs an event body the way the simulated provider does (checkout and tests). */
export function signSimulated(secret: string, rawBody: Uint8Array): string {
  return hmacHex(secret, rawBody);
}

/**
 * The simulated provider (spec "Simulated checkout", A114): a checkout is the app's own hosted
 * page, events are HMAC-signed JSON, and settlements derive from succeeded payments (2 days later,
 * fee 2 % half up). It speaks the same contract as Razorpay and runs the same suite.
 */
export function createSimulatedProvider(config: SimulatedConfig): PaymentProvider {
  return {
    name: "simulated",
    async createCheckout(request: CheckoutRequest): Promise<Checkout> {
      return {
        providerOrderId: `sim_order_${request.paymentId}`,
        checkoutUrl: `/simulated-checkout/${request.paymentId}`,
      };
    },
    verifyWebhook(rawBody, headers) {
      return signatureMatches(config.secret, rawBody, headers.get(SIMULATED_SIGNATURE_HEADER));
    },
    parseEvent(rawBody): ProviderEvent {
      const body = eventSchema.parse(JSON.parse(new TextDecoder().decode(rawBody)));
      const kind =
        body.type === "payment.succeeded"
          ? "succeeded"
          : body.type === "payment.failed"
            ? "failed"
            : "reversed";
      return {
        eventId: body.id,
        kind,
        orgId: body.orgId,
        paymentId: body.paymentId,
        providerOrderId: body.orderId,
        providerPaymentId: body.providerPaymentId,
        amountPaise: body.amountPaise,
        feePaise: null,
        reasonCode: body.reasonCode ?? null,
      };
    },
    async fetchSettlements(range): Promise<ProviderSettlementRow[]> {
      const rows = (await config.settleable?.(range)) ?? [];
      return rows
        .map((row) => {
          const feeAll = Math.floor((row.amountPaise * 2 + 50) / 100);
          const tax = Math.floor((feeAll * 18 + 50) / 118);
          return {
            settlementRef: `SIMSET-${addDays(row.succeededOn, 2)}`,
            providerPaymentId: row.providerPaymentId,
            grossPaise: row.amountPaise,
            feePaise: feeAll - tax,
            taxPaise: tax,
            netPaise: row.amountPaise - feeAll,
            settledOn: addDays(row.succeededOn, 2),
            notesOrgId: row.orgId,
          };
        })
        .filter((row) => row.settledOn >= range.from && row.settledOn <= range.to);
    },
  };
}
