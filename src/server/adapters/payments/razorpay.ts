import { z } from "zod";
import { signatureMatches } from "./signature";
import type {
  Checkout,
  CheckoutRequest,
  PaymentProvider,
  ProviderEvent,
  ProviderSettlementRow,
} from "./types";

/*
 * Razorpay in test mode (ADR-009, ADR-025): Payment Links created with `fetch` and Basic auth, no
 * SDK, no `checkout.js`. The adapter copies only ids, amounts, notes and reason codes out of a
 * payload: never `email`, `contact`, `vpa`, `card` or `bank` fields, which Razorpay payloads
 * carry for the payer.
 */

const API = "https://api.razorpay.com";

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

// Razorpay sends `[]` for empty notes: anything that isn't an object counts as no notes.
const notesSchema = z.preprocess(
  (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null),
  z
    .object({ org_id: z.string().optional(), payment_id: z.string().optional() })
    .passthrough()
    .nullable(),
);

const entity = <T extends z.ZodType>(inner: T) => z.object({ entity: inner });

const paymentEntity = z
  .object({
    id: z.string(),
    amount: z.number().int().optional(),
    fee: z.number().int().nullish(),
    notes: notesSchema.optional(),
    error_code: z.string().nullish(),
  })
  .passthrough();

const linkEntity = z
  .object({ id: z.string(), amount: z.number().int().optional(), notes: notesSchema.optional() })
  .passthrough();

const eventSchema = z
  .object({
    event: z.string(),
    payload: z
      .object({
        payment_link: entity(linkEntity).optional(),
        payment: entity(paymentEntity).optional(),
        refund: entity(
          z.object({ id: z.string(), payment_id: z.string().optional() }).passthrough(),
        ).optional(),
        dispute: entity(
          z.object({ id: z.string(), payment_id: z.string().optional() }).passthrough(),
        ).optional(),
      })
      .passthrough(),
  })
  .passthrough();

/** `YYYY-MM-DD` days from `from` to `to`, inclusive. */
function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  const end = new Date(`${to}T00:00:00Z`).getTime();
  for (let t = new Date(`${from}T00:00:00Z`).getTime(); t <= end; t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

const reconSchema = z.object({
  items: z.array(
    z
      .object({
        entity_id: z.string(),
        type: z.string(),
        amount: z.number().int(),
        fee: z.number().int().nullish(),
        tax: z.number().int().nullish(),
        credit: z.number().int().nullish(),
        settlement_id: z.string().nullish(),
        settled_at: z.number().int().nullish(),
        notes: z.unknown().optional(),
      })
      .passthrough(),
  ),
  count: z.number().int().optional(),
});

export function createRazorpayProvider(config: RazorpayConfig): PaymentProvider {
  const doFetch = config.fetch ?? fetch;
  const auth = `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64")}`;

  return {
    name: "razorpay",
    async createCheckout(request: CheckoutRequest): Promise<Checkout> {
      const response = await doFetch(`${API}/v1/payment_links`, {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        // No `customer` and no `notify`: Razorpay must not email or SMS the resident from the
        // platform account.
        body: JSON.stringify({
          amount: request.amountPaise,
          currency: "INR",
          description: request.description,
          reference_id: request.paymentId,
          expire_by: Math.floor(request.expiresAt.getTime() / 1000),
          callback_url: request.returnUrl,
          callback_method: "get",
          notes: { org_id: request.orgId, payment_id: request.paymentId },
        }),
      });
      if (!response.ok) throw new Error(`razorpay: payment link refused (${response.status})`);
      const body = z
        .object({ id: z.string(), short_url: z.string().url() })
        .parse(await response.json());
      return { providerOrderId: body.id, checkoutUrl: body.short_url };
    },

    verifyWebhook(rawBody, headers) {
      return signatureMatches(config.webhookSecret, rawBody, headers.get("x-razorpay-signature"));
    },

    parseEvent(rawBody, headers): ProviderEvent {
      const eventId = headers.get("x-razorpay-event-id");
      if (!eventId) throw new Error("razorpay: missing event id");
      const body = eventSchema.parse(JSON.parse(new TextDecoder().decode(rawBody)));
      const link = body.payload.payment_link?.entity;
      const payment = body.payload.payment?.entity;
      const ids = (notes: z.infer<typeof notesSchema> | undefined) => ({
        orgId: notes?.org_id ?? null,
        paymentId: notes?.payment_id ?? null,
      });
      const base = {
        eventId,
        providerOrderId: link?.id ?? null,
        providerPaymentId: payment?.id ?? null,
        amountPaise: payment?.amount ?? null,
        feePaise: payment?.fee ?? null,
        reasonCode: null as string | null,
      };
      switch (body.event) {
        case "payment_link.paid":
          return { ...base, kind: "succeeded", ...ids(link?.notes) };
        case "payment_link.expired":
          return {
            ...base,
            kind: "failed",
            amountPaise: null,
            feePaise: null,
            reasonCode: "EXPIRED",
            ...ids(link?.notes),
          };
        case "payment_link.cancelled":
          return {
            ...base,
            kind: "failed",
            amountPaise: null,
            feePaise: null,
            reasonCode: "CANCELLED",
            ...ids(link?.notes),
          };
        case "payment.failed": {
          // Only a payment that carries our ids belongs to us; the shared account sees others'.
          const own = ids(payment?.notes);
          if (!own.orgId || !own.paymentId) {
            return { ...base, kind: "ignored", orgId: null, paymentId: null };
          }
          return {
            ...base,
            kind: "failed",
            reasonCode: (payment?.error_code ?? "PAYMENT_FAILED").slice(0, 40),
            ...own,
          };
        }
        case "refund.processed":
        case "payment.dispute.lost":
          return { ...base, kind: "reversed", ...ids(payment?.notes ?? link?.notes) };
        default:
          return { ...base, kind: "ignored", orgId: null, paymentId: null };
      }
    },

    async fetchSettlements(range): Promise<ProviderSettlementRow[]> {
      const rows: ProviderSettlementRow[] = [];
      for (const day of daysBetween(range.from, range.to)) {
        const [year, month, date] = day.split("-").map(Number) as [number, number, number];
        for (let skip = 0; ; skip += 100) {
          const url = `${API}/v1/settlements/recon/combined?year=${year}&month=${month}&day=${date}&count=100&skip=${skip}`;
          const response = await doFetch(url, { headers: { authorization: auth } });
          if (!response.ok) throw new Error(`razorpay: settlements refused (${response.status})`);
          const page = reconSchema.parse(await response.json());
          for (const item of page.items) {
            if (item.type !== "payment" || !item.settlement_id || !item.settled_at) continue;
            const notes = (item.notes ?? null) as { org_id?: string } | null;
            // Razorpay's `fee` includes the tax: the fee shown apart is what is left of it.
            const feeAll = item.fee ?? 0;
            const tax = item.tax ?? 0;
            rows.push({
              settlementRef: item.settlement_id,
              providerPaymentId: item.entity_id,
              grossPaise: item.amount,
              feePaise: Math.max(feeAll - tax, 0),
              taxPaise: tax,
              netPaise: item.credit ?? item.amount - feeAll,
              settledOn: new Date(item.settled_at * 1000).toISOString().slice(0, 10),
              notesOrgId: typeof notes?.org_id === "string" ? notes.org_id : null,
            });
          }
          if (page.items.length < 100) break;
        }
      }
      return rows;
    },
  };
}
