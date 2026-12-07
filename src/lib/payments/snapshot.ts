/*
 * What a payment stores to draw its receipt without asking anyone else (P34, spec "Snapshot"):
 * the organisation, property, resident (phone masked), amount, method, reference, date, who
 * recorded it, each allocation and the advance credit. The receipt PDF reads only this.
 */

export interface ReceiptSnapshot {
  version: 1;
  number: string;
  organization: { name: string };
  property: { name: string; address: string };
  /** The phone is masked to its last 4 digits (N6). */
  resident: { name: string; phoneMasked: string };
  amountPaise: number;
  method: "cash" | "bank_transfer" | "upi_offline" | "online" | "opening_balance";
  reference: string | null;
  receivedOn: string;
  /** Staff name, or "Online" with the provider's payment id in `providerPaymentId`. */
  recordedBy: string;
  providerPaymentId: string | null;
  allocations: { invoiceId: string; invoiceNumber: string; amountPaise: number }[];
  creditPaise: number;
}
