import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ReceiptSnapshot } from "@/lib/payments/snapshot";
import { UUID, notFound, pageSizeOf, type BillingDeps } from "../billing/common";
import { db } from "../db/client";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { listOpenInvoices } from "./allocate";
import { statementPage, statementSchema, type Statement } from "./statement";

/*
 * What a resident reads of their own payments (FR-15, spec "Portal"): their dues, credit and
 * deposit held, their payments with receipts, one payment and their statement. `ledger.view` is
 * ◐ for a resident: ownership decides, so another resident's payment is `NOT_FOUND`, like an
 * unknown id. No other resident's name appears in anything they read.
 */

async function ownResidentId(tx: Transaction, ctx: AuthzCtx): Promise<string> {
  if (authorize(ctx, "ledger.view") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const { rows } = await tx.execute<{ id: string }>(
    sql`select id from residents where org_id = ${ctx.orgId} and user_id = ${ctx.userId}`,
  );
  if (!rows[0]) throw notFound();
  return rows[0].id;
}

export interface OwnPaymentSummary {
  id: string;
  receiptNumber: string | null;
  method: "cash" | "bank_transfer" | "upi_offline" | "online" | "opening_balance";
  status: "pending" | "succeeded" | "failed" | "reversed";
  amountPaise: number;
  receivedOn: string | null;
  createdAt: Date;
  propertyName: string;
  proofStatus: "pending" | "accepted" | "rejected" | null;
  /** The reviewer's note on a rejected claim. */
  reviewNote: string | null;
}

export interface PayableInvoice {
  id: string;
  number: string;
  dueDate: string;
  duePaise: number;
  propertyId: string;
}

export interface OwnPaymentsOverview {
  /** Open invoices (an amount due above 0), oldest due first: what "Pay now" offers. */
  payable: PayableInvoice[];
  /** Σ `receivable`; negative is advance credit. */
  duesPaise: number;
  creditPaise: number;
  depositHeldPaise: number;
  payments: OwnPaymentSummary[];
}

/** The resident's dues, credit and deposit held, and their payments, newest first. */
export async function getOwnPayments(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<OwnPaymentsOverview> {
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      const { rows: totals } = await tx.execute<{ dues: string; deposit: string }>(sql`
        select coalesce(sum(amount_paise) filter (where account = 'receivable'), 0)::text as dues,
               (-coalesce(sum(amount_paise) filter (where account = 'deposit_liability'), 0))::text as deposit
          from ledger_entries where org_id = ${ctx.orgId} and resident_id = ${residentId}`);
      const { rows } = await tx.execute<{
        id: string;
        receipt_number: string | null;
        method: OwnPaymentSummary["method"];
        status: OwnPaymentSummary["status"];
        amount: string;
        received_on: string | null;
        created_at: string;
        property_name: string;
        proof_status: OwnPaymentSummary["proofStatus"];
        review_note: string | null;
      }>(sql`
        select p.id, p.receipt_number, p.method, p.status, p.amount_paise::text as amount,
               p.received_on::text, p.created_at, pr.name as property_name, p.proof_status,
               p.review_note
          from payments p join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where p.org_id = ${ctx.orgId} and p.resident_id = ${residentId}
         order by coalesce(p.received_on, p.created_at::date) desc, p.created_at desc, p.id desc
         limit 100`);
      const dues = Number(totals[0]!.dues);
      const { rows: places } = await tx.execute<{ property_id: string }>(sql`
        select distinct property_id from invoices
         where org_id = ${ctx.orgId} and resident_id = ${residentId}
           and kind in ('cycle', 'adhoc', 'deposit') and status <> 'void'`);
      const payable: PayableInvoice[] = [];
      for (const place of places) {
        for (const invoice of await listOpenInvoices(
          tx,
          ctx.orgId,
          residentId,
          place.property_id,
        )) {
          payable.push({ ...invoice, propertyId: place.property_id });
        }
      }
      payable.sort(
        (a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number),
      );
      return {
        payable,
        duesPaise: Math.max(dues, 0),
        creditPaise: Math.max(-dues, 0),
        depositHeldPaise: Number(totals[0]!.deposit),
        payments: rows.map((row) => ({
          id: row.id,
          receiptNumber: row.receipt_number,
          method: row.method,
          status: row.status,
          amountPaise: Number(row.amount),
          receivedOn: row.received_on,
          createdAt: new Date(row.created_at),
          propertyName: row.property_name,
          proofStatus: row.proof_status,
          reviewNote: row.review_note,
        })),
      };
    },
    deps.database ?? db(),
  );
}

export interface OwnPaymentDetail extends OwnPaymentSummary {
  reference: string | null;
  failureCode: string | null;
  snapshot: ReceiptSnapshot | null;
  reversedAt: Date | null;
  provider: string | null;
  providerOrderId: string | null;
  expiresAt: Date | null;
}

/** One of the resident's own payments. Another resident's and an unknown id are `NOT_FOUND`. */
export async function getOwnPayment(
  ctx: AuthzCtx,
  rawInput: { paymentId: string },
  deps: BillingDeps = {},
): Promise<OwnPaymentDetail> {
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      if (!UUID.test(rawInput.paymentId)) throw notFound();
      const { rows } = await tx.execute<{
        id: string;
        receipt_number: string | null;
        method: OwnPaymentSummary["method"];
        status: OwnPaymentSummary["status"];
        amount: string;
        received_on: string | null;
        created_at: string;
        property_name: string;
        proof_status: OwnPaymentSummary["proofStatus"];
        review_note: string | null;
        reference: string | null;
        failure_code: string | null;
        snapshot: ReceiptSnapshot | null;
        reversed_at: string | null;
        provider: string | null;
        provider_order_id: string | null;
        expires_at: string | null;
      }>(sql`
        select p.id, p.receipt_number, p.method, p.status, p.amount_paise::text as amount,
               p.received_on::text, p.created_at, pr.name as property_name, p.proof_status,
               p.review_note, p.reference, p.failure_code, p.snapshot, p.reversed_at, p.provider,
               p.provider_order_id, p.expires_at
          from payments p join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where p.id = ${rawInput.paymentId} and p.org_id = ${ctx.orgId}
           and p.resident_id = ${residentId}`);
      const row = rows[0];
      if (!row) throw notFound();
      return {
        id: row.id,
        receiptNumber: row.receipt_number,
        method: row.method,
        status: row.status,
        amountPaise: Number(row.amount),
        receivedOn: row.received_on,
        createdAt: new Date(row.created_at),
        propertyName: row.property_name,
        proofStatus: row.proof_status,
        reviewNote: row.review_note,
        reference: row.reference,
        failureCode: row.failure_code,
        snapshot: row.snapshot,
        reversedAt: row.reversed_at ? new Date(row.reversed_at) : null,
        provider: row.provider,
        providerOrderId: row.provider_order_id,
        expiresAt: row.expires_at ? new Date(row.expires_at) : null,
      };
    },
    deps.database ?? db(),
  );
}

/** The resident's own statement (`ledger.view` ◐), 20 rows a page with the opening balance. */
export async function getOwnStatement(
  ctx: AuthzCtx,
  rawInput: Omit<z.input<typeof statementSchema>, "residentId"> = {},
  deps: BillingDeps = {},
): Promise<Statement> {
  const input = z.strictObject({ page: statementSchema.shape.page }).parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      return statementPage(tx, ctx.orgId, residentId, input.page ?? 1, pageSizeOf(deps));
    },
    deps.database ?? db(),
  );
}

export interface OwnReceipt {
  id: string;
  receiptNumber: string;
  method: OwnPaymentSummary["method"];
  amountPaise: number;
  receivedOn: string;
  invoiceNumbers: string[];
}

/** The resident's own receipts (`ledger.view` ◐), newest first, one page at a time. */
export async function listOwnReceipts(
  ctx: AuthzCtx,
  rawInput: { page?: number } = {},
  deps: BillingDeps = {},
): Promise<{ rows: OwnReceipt[]; total: number; page: number; pageSize: number }> {
  const input = z
    .strictObject({ page: z.number().int().min(1).max(10_000).optional() })
    .parse(rawInput);
  const page = input.page ?? 1;
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      const { rows: count } = await tx.execute<{ n: string }>(sql`
        select count(*)::text as n from payments
         where org_id = ${ctx.orgId} and resident_id = ${residentId}
           and status = 'succeeded' and receipt_number is not null`);
      const { rows } = await tx.execute<{
        id: string;
        receipt_number: string;
        method: OwnPaymentSummary["method"];
        amount: string;
        received_on: string;
        numbers: string[] | null;
      }>(sql`
        select p.id, p.receipt_number, p.method, p.amount_paise::text as amount,
               coalesce(p.received_on, p.created_at::date)::text as received_on,
               (select array_agg(distinct i.number order by i.number)
                  from payment_allocations a
                  join invoices i on i.id = a.invoice_id and i.org_id = a.org_id
                 where a.payment_id = p.id and a.org_id = p.org_id
                   and a.released_at is null) as numbers
          from payments p
         where p.org_id = ${ctx.orgId} and p.resident_id = ${residentId}
           and p.status = 'succeeded' and p.receipt_number is not null
         order by coalesce(p.received_on, p.created_at::date) desc, p.created_at desc, p.id desc
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      return {
        total: Number(count[0]!.n),
        page,
        pageSize,
        rows: rows.map((row) => ({
          id: row.id,
          receiptNumber: row.receipt_number,
          method: row.method,
          amountPaise: Number(row.amount),
          receivedOn: row.received_on,
          invoiceNumbers: row.numbers ?? [],
        })),
      };
    },
    deps.database ?? db(),
  );
}
