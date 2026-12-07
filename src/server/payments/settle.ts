import "server-only";
import { sql } from "drizzle-orm";
import { maskPhone } from "@/lib/billing/snapshot";
import type { ReceiptSnapshot } from "@/lib/payments/snapshot";
import type { Transaction } from "../db/tenant";
import { postTransaction } from "../ledger/post";
import { planAllocation, type PlannedAllocation } from "./allocate";
import { nextReceiptNumber } from "./receipts";

/** What a payment needs to succeed: the fields of its row that the receipt and ledger use. */
export interface PaymentToSettle {
  id: string;
  orgId: string;
  propertyId: string;
  residentId: string;
  amountPaise: number;
  method: ReceiptSnapshot["method"];
  reference: string | null;
  providerPaymentId: string | null;
}

export interface Settled {
  receiptNumber: string;
  snapshot: ReceiptSnapshot;
  ledgerTransactionId: string;
  allocations: PlannedAllocation[];
  creditPaise: number;
}

/**
 * The money side of a payment succeeding, shared by every way it can (staff record it, an
 * accepted claim, a verified provider event, a matched settlement): plans the allocation (the
 * picked invoices first, then the oldest due), takes the receipt number (the sequence is locked
 * last), builds the receipt snapshot and posts the ledger transaction (`cash_clearing` +amount,
 * `receivable` -amount). It writes neither the payment row nor the allocations: the caller does
 * (inserting the row needs the number, the ledger id and the snapshot at once, and the
 * allocations need the row). The caller holds the resident's lock and the payment's.
 */
export async function settlePayment(
  tx: Transaction,
  payment: PaymentToSettle,
  options: {
    invoiceIds?: readonly string[];
    /** A picked invoice that isn't open is `NOT_FOUND` (staff) rather than skipped (provider). */
    strict: boolean;
    receivedOn: string;
    /** The member who recorded it; null for the system (a provider event). */
    recordedBy: string | null;
  },
): Promise<Settled> {
  const { allocations, creditPaise } = await planAllocation(tx, {
    orgId: payment.orgId,
    residentId: payment.residentId,
    propertyId: payment.propertyId,
    amountPaise: payment.amountPaise,
    invoiceIds: options.invoiceIds,
    strict: options.strict,
  });
  const receiptNumber = await nextReceiptNumber(tx, payment.orgId);

  const { rows } = await tx.execute<{
    org_name: string;
    property_name: string;
    address: string;
    resident_name: string;
    phone: string;
    staff_name: string | null;
  }>(sql`
    select o.name as org_name, p.name as property_name, p.address,
           r.full_name as resident_name, r.phone_e164 as phone,
           (select u.name from "user" u where u.id = ${options.recordedBy}) as staff_name
      from properties p
      join organizations o on o.id = p.org_id
      join residents r on r.id = ${payment.residentId} and r.org_id = p.org_id
     where p.id = ${payment.propertyId} and p.org_id = ${payment.orgId}`);
  const row = rows[0]!;
  const snapshot: ReceiptSnapshot = {
    version: 1,
    number: receiptNumber,
    organization: { name: row.org_name },
    property: { name: row.property_name, address: row.address },
    resident: { name: row.resident_name, phoneMasked: maskPhone(row.phone) },
    amountPaise: payment.amountPaise,
    method: payment.method,
    reference: payment.reference,
    receivedOn: options.receivedOn,
    recordedBy: payment.method === "online" ? "Online" : (row.staff_name ?? "Staff"),
    providerPaymentId: payment.providerPaymentId,
    allocations,
    creditPaise,
  };

  const ledgerTransactionId = await postTransaction(tx, {
    orgId: payment.orgId,
    residentId: payment.residentId,
    type: "payment",
    source: { type: "payment", id: payment.id },
    memo: receiptNumber,
    createdBy: options.recordedBy,
    entries: [
      { account: "cash_clearing", amountPaise: payment.amountPaise },
      { account: "receivable", amountPaise: -payment.amountPaise },
    ],
  });
  return { receiptNumber, snapshot, ledgerTransactionId, allocations, creditPaise };
}
