/*
 * The payment provider contract (ADR-009, refined by ADR-025). Two back-ends implement it, the
 * simulated provider and Razorpay in test mode, and one contract suite runs against both. The
 * adapter never touches the database and never stores or returns a payer's contact details.
 */

export type ProviderName = "simulated" | "razorpay";

export interface CheckoutRequest {
  orgId: string;
  paymentId: string;
  amountPaise: number;
  description: string;
  /** Where the provider sends the payer back (a portal page that only shows the status). */
  returnUrl: string;
  expiresAt: Date;
}

export interface Checkout {
  providerOrderId: string;
  checkoutUrl: string;
}

/** A verified webhook call in the shape the state machine reads (spec "State machine"). */
export interface ProviderEvent {
  eventId: string;
  kind: "succeeded" | "failed" | "reversed" | "ignored";
  orgId: string | null;
  paymentId: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amountPaise: number | null;
  /** Fee including tax, when the event carries it (informational: fees post from settlements). */
  feePaise: number | null;
  /** A provider reason code for a failure (no free text). */
  reasonCode: string | null;
}

/** One row of the provider's payout for one provider payment. */
export interface ProviderSettlementRow {
  settlementRef: string;
  providerPaymentId: string;
  grossPaise: number;
  feePaise: number;
  taxPaise: number;
  netPaise: number;
  /** A calendar date (`2026-12-07`). */
  settledOn: string;
  /** The organisation named in the payment's notes, when it names one. */
  notesOrgId: string | null;
}

export interface PaymentProvider {
  readonly name: ProviderName;
  /** Called outside any database transaction. */
  createCheckout(request: CheckoutRequest): Promise<Checkout>;
  /** HMAC-SHA256 over the raw bytes, compared in constant time. */
  verifyWebhook(rawBody: Uint8Array, headers: Headers): boolean;
  /** Throws when the body isn't a well-formed event of this provider. */
  parseEvent(rawBody: Uint8Array, headers: Headers): ProviderEvent;
  fetchSettlements(range: { from: string; to: string }): Promise<ProviderSettlementRow[]>;
}
