import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { ReceiptSnapshot } from "@/lib/payments/snapshot";
import { propertyDate, DEFAULT_TIME_ZONE } from "@/lib/dates";
import {
  dateField,
  clockOf,
  pageSizeOf,
  UUID,
  notFound,
  type BillingDeps,
} from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { PAYMENT_METHOD_VALUES, PAYMENT_STATUS_VALUES } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { listOpenInvoices, splitAmount, type OpenInvoice } from "./allocate";

/*
 * Staff reads of payments (spec "Screens"): the payment list, one payment, the tiles, the
 * resident search and the allocation preview. Every read is `ledger.view` inside the caller's
 * property scope. A resident reads only their own payments, through the portal queries.
 */

/** The staff-only guard of the list reads: a resident's ◐ is not the whole ledger. */
export function staffScope(ctx: AuthzCtx, column: SQL = sql`p.property_id`): SQL {
  if (authorize(ctx, "ledger.view") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  return ctx.propertyScope === "all" ? sql`true` : inList(sql`${column}::text`, ctx.propertyScope);
}

export interface InvoiceAllocationView {
  allocationId: string;
  /** Null when the money came out of the deposit at a settlement (ADR-033). */
  paymentId: string | null;
  receiptNumber: string | null;
  amountPaise: number;
  createdAt: Date;
  releasedAt: Date | null;
  releaseReason: string | null;
}

/** The allocations of one invoice, live and released, oldest first (the invoice page). */
export async function listInvoiceAllocations(
  tx: Transaction,
  invoiceId: string,
): Promise<InvoiceAllocationView[]> {
  const { rows } = await tx.execute<{
    id: string;
    payment_id: string | null;
    receipt_number: string | null;
    amount: string;
    created_at: string;
    released_at: string | null;
    release_reason: string | null;
  }>(sql`
    select pa.id, pa.payment_id, p.receipt_number, pa.amount_paise::text as amount,
           pa.created_at, pa.released_at, pa.release_reason
      from payment_allocations pa
      left join payments p on p.id = pa.payment_id and p.org_id = pa.org_id
     where pa.invoice_id = ${invoiceId}
     order by pa.created_at, pa.id`);
  return rows.map((row) => ({
    allocationId: row.id,
    paymentId: row.payment_id,
    receiptNumber: row.receipt_number,
    amountPaise: Number(row.amount),
    createdAt: new Date(row.created_at),
    releasedAt: row.released_at ? new Date(row.released_at) : null,
    releaseReason: row.release_reason,
  }));
}

export const listPaymentsSchema = z.strictObject({
  propertyId: z.uuid({ error: "Pick a property from the list." }).optional(),
  method: z.enum(PAYMENT_METHOD_VALUES, { error: "Pick a method from the list." }).optional(),
  status: z.enum(PAYMENT_STATUS_VALUES, { error: "Pick a status from the list." }).optional(),
  from: dateField("the first date").optional(),
  to: dateField("the last date").optional(),
  resident: z.string().trim().max(80).optional(),
  residentId: z.uuid({ error: "Pick a resident from the list." }).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface PaymentSummary {
  id: string;
  receiptNumber: string | null;
  residentId: string;
  residentName: string;
  propertyId: string;
  propertyName: string;
  method: (typeof PAYMENT_METHOD_VALUES)[number];
  status: (typeof PAYMENT_STATUS_VALUES)[number];
  amountPaise: number;
  receivedOn: string | null;
  createdAt: Date;
  proofStatus: "pending" | "accepted" | "rejected" | null;
}

export interface PaymentPage {
  payments: PaymentSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * `listPayments` (`ledger.view`): the payments of the caller's properties, newest first
 * (received date, then id), filtered by property, method, status, a date range and a resident's
 * name, one page at a time. A malformed filter is `VALIDATION_FAILED`.
 */
export async function listPayments(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listPaymentsSchema> = {},
  deps: BillingDeps = {},
): Promise<PaymentPage> {
  const scope = staffScope(ctx);
  const input = listPaymentsSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const where = sql.join(
    [
      sql`p.org_id = ${ctx.orgId}`,
      scope,
      input.propertyId ? sql`p.property_id = ${input.propertyId}` : sql`true`,
      input.method ? sql`p.method = ${input.method}` : sql`true`,
      input.status ? sql`p.status = ${input.status}` : sql`true`,
      input.from
        ? sql`coalesce(p.received_on, p.created_at::date) >= ${input.from}::date`
        : sql`true`,
      input.to ? sql`coalesce(p.received_on, p.created_at::date) <= ${input.to}::date` : sql`true`,
      input.residentId ? sql`p.resident_id = ${input.residentId}` : sql`true`,
      input.resident
        ? sql`position(lower(${input.resident}) in lower(r.full_name)) > 0`
        : sql`true`,
    ],
    sql` and `,
  );
  return withTenant(
    ctx,
    async (tx) => {
      const { rows: counted } = await tx.execute<{ n: string }>(sql`
        select count(*)::text as n from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
         where ${where}`);
      const { rows } = await tx.execute<{
        id: string;
        receipt_number: string | null;
        resident_id: string;
        resident_name: string;
        property_id: string;
        property_name: string;
        method: PaymentSummary["method"];
        status: PaymentSummary["status"];
        amount: string;
        received_on: string | null;
        created_at: string;
        proof_status: PaymentSummary["proofStatus"];
      }>(sql`
        select p.id, p.receipt_number, p.resident_id, r.full_name as resident_name, p.property_id,
               pr.name as property_name, p.method, p.status, p.amount_paise::text as amount,
               p.received_on::text, p.created_at, p.proof_status
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where ${where}
         order by coalesce(p.received_on, p.created_at::date) desc, p.id desc
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      return {
        payments: rows.map((row) => ({
          id: row.id,
          receiptNumber: row.receipt_number,
          residentId: row.resident_id,
          residentName: row.resident_name,
          propertyId: row.property_id,
          propertyName: row.property_name,
          method: row.method,
          status: row.status,
          amountPaise: Number(row.amount),
          receivedOn: row.received_on,
          createdAt: new Date(row.created_at),
          proofStatus: row.proof_status,
        })),
        total: Number(counted[0]!.n),
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export interface PaymentDetail extends PaymentSummary {
  reference: string | null;
  note: string | null;
  recordedByName: string | null;
  snapshot: ReceiptSnapshot | null;
  provider: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  failureCode: string | null;
  reviewNote: string | null;
  reversedAt: Date | null;
  reverseReason: string | null;
  allocations: {
    id: string;
    invoiceId: string;
    invoiceNumber: string;
    amountPaise: number;
    releasedAt: Date | null;
    releaseReason: string | null;
  }[];
  /** Advance credit: succeeded and not allocated. */
  creditPaise: number;
}

export const paymentIdSchema = z.strictObject({ paymentId: z.string().max(64) });

/**
 * `getPayment` (`ledger.view`): one payment with its allocations. Another organisation's, an
 * unknown id and a property outside the caller's scope are all `NOT_FOUND`.
 */
export async function getPayment(
  ctx: AuthzCtx,
  rawInput: z.input<typeof paymentIdSchema>,
  deps: BillingDeps = {},
): Promise<PaymentDetail> {
  staffScope(ctx);
  const input = paymentIdSchema.parse(rawInput);
  if (!UUID.test(input.paymentId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        receipt_number: string | null;
        resident_id: string;
        resident_name: string;
        property_id: string;
        property_name: string;
        method: PaymentSummary["method"];
        status: PaymentSummary["status"];
        amount: string;
        received_on: string | null;
        created_at: string;
        proof_status: PaymentSummary["proofStatus"];
        reference: string | null;
        note: string | null;
        recorded_by_name: string | null;
        snapshot: ReceiptSnapshot | null;
        provider: string | null;
        provider_order_id: string | null;
        provider_payment_id: string | null;
        failure_code: string | null;
        review_note: string | null;
        reversed_at: string | null;
        reverse_reason: string | null;
      }>(sql`
        select p.id, p.receipt_number, p.resident_id, r.full_name as resident_name, p.property_id,
               pr.name as property_name, p.method, p.status, p.amount_paise::text as amount,
               p.received_on::text, p.created_at, p.proof_status, p.reference, p.note,
               (select u.name from "user" u where u.id = p.recorded_by) as recorded_by_name,
               p.snapshot, p.provider, p.provider_order_id, p.provider_payment_id, p.failure_code,
               p.review_note, p.reversed_at, p.reverse_reason
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where p.id = ${input.paymentId} and p.org_id = ${ctx.orgId}`);
      const row = rows[0];
      if (!row) throw notFound();
      authorize(ctx, "ledger.view", { orgId: ctx.orgId, propertyId: row.property_id });
      const { rows: allocations } = await tx.execute<{
        id: string;
        invoice_id: string;
        number: string;
        amount: string;
        released_at: string | null;
        release_reason: string | null;
      }>(sql`
        select pa.id, pa.invoice_id, i.number, pa.amount_paise::text as amount, pa.released_at,
               pa.release_reason
          from payment_allocations pa join invoices i on i.id = pa.invoice_id and i.org_id = pa.org_id
         where pa.payment_id = ${row.id}
         order by pa.created_at, pa.id`);
      const live = allocations
        .filter((a) => !a.released_at)
        .reduce((sum, a) => sum + Number(a.amount), 0);
      return {
        id: row.id,
        receiptNumber: row.receipt_number,
        residentId: row.resident_id,
        residentName: row.resident_name,
        propertyId: row.property_id,
        propertyName: row.property_name,
        method: row.method,
        status: row.status,
        amountPaise: Number(row.amount),
        receivedOn: row.received_on,
        createdAt: new Date(row.created_at),
        proofStatus: row.proof_status,
        reference: row.reference,
        note: row.note,
        recordedByName: row.recorded_by_name,
        snapshot: row.snapshot,
        provider: row.provider,
        providerOrderId: row.provider_order_id,
        providerPaymentId: row.provider_payment_id,
        failureCode: row.failure_code,
        reviewNote: row.review_note,
        reversedAt: row.reversed_at ? new Date(row.reversed_at) : null,
        reverseReason: row.reverse_reason,
        allocations: allocations.map((a) => ({
          id: a.id,
          invoiceId: a.invoice_id,
          invoiceNumber: a.number,
          amountPaise: Number(a.amount),
          releasedAt: a.released_at ? new Date(a.released_at) : null,
          releaseReason: a.release_reason,
        })),
        creditPaise: row.status === "succeeded" ? Number(row.amount) - live : 0,
      };
    },
    deps.database ?? db(),
  );
}

export interface PaymentsSummary {
  receivedThisMonthPaise: number;
  onlinePending: number;
}

/** The Payments page's tiles: received this month in the caller's scope, online pending. */
export async function paymentsSummary(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<PaymentsSummary> {
  const scope = staffScope(ctx);
  const today = propertyDate(clockOf(deps).now(), DEFAULT_TIME_ZONE);
  const monthStart = `${today.slice(0, 7)}-01`;
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ received: string; pending: string }>(sql`
        select coalesce(sum(p.amount_paise) filter (
                 where p.status = 'succeeded' and p.received_on >= ${monthStart}::date), 0)::text as received,
               count(*) filter (where p.method = 'online' and p.status = 'pending')::text as pending
          from payments p where p.org_id = ${ctx.orgId} and ${scope}`);
      return {
        receivedThisMonthPaise: Number(rows[0]!.received),
        onlinePending: Number(rows[0]!.pending),
      };
    },
    deps.database ?? db(),
  );
}

export const searchPayersSchema = z.strictObject({ q: z.string().trim().max(80).optional() });

export interface PayableResident {
  residentId: string;
  name: string;
  propertyId: string;
  propertyName: string;
}

/**
 * Residents who have or had a checked-in stay in the caller's properties (`payment.record`
 * picks one to record a payment), matched by name, 20 at most, with the property of the stay.
 */
export async function searchPayableResidents(
  ctx: AuthzCtx,
  rawInput: z.input<typeof searchPayersSchema> = {},
  deps: BillingDeps = {},
): Promise<PayableResident[]> {
  if (authorize(ctx, "payment.record") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const input = searchPayersSchema.parse(rawInput);
  const scope =
    ctx.propertyScope === "all" ? sql`true` : inList(sql`s.property_id::text`, ctx.propertyScope);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        resident_id: string;
        full_name: string;
        property_id: string;
        property_name: string;
      }>(sql`
        select distinct on (r.id, s.property_id) r.id as resident_id, r.full_name, s.property_id,
               p.name as property_name
          from stays s
          join residents r on r.id = s.resident_id and r.org_id = s.org_id
          join properties p on p.id = s.property_id and p.org_id = s.org_id
         where s.org_id = ${ctx.orgId} and s.kind = 'stay' and s.status in ('active', 'ended')
           and s.billing_start is not null and ${scope}
           and (${input.q ?? null}::text is null
                or position(lower(${input.q ?? ""}) in lower(r.full_name)) > 0)
         order by r.id, s.property_id`);
      return rows
        .map((row) => ({
          residentId: row.resident_id,
          name: row.full_name,
          propertyId: row.property_id,
          propertyName: row.property_name,
        }))
        .sort(
          (a, b) => a.name.localeCompare(b.name) || a.propertyName.localeCompare(b.propertyName),
        )
        .slice(0, 20);
    },
    deps.database ?? db(),
  );
}

export const previewAllocationSchema = z.strictObject({
  residentId: z.string().max(64),
  propertyId: z.string().max(64),
  amountPaise: z.number().int().min(0).max(1_000_000_000_000).optional(),
  invoiceIds: z.array(z.string().max(64)).max(20).optional(),
});

export interface AllocationPreview {
  openInvoices: (OpenInvoice & { allocatedNowPaise: number })[];
  creditPaise: number;
}

/**
 * `previewAllocation` (`payment.record`, staff): the resident's open invoices in a property and
 * how an amount would be applied (the record-payment form's live preview). Writes nothing and
 * takes no locks. A resident or property outside the caller's reach is `NOT_FOUND`.
 */
export async function previewAllocation(
  ctx: AuthzCtx,
  rawInput: z.input<typeof previewAllocationSchema>,
  deps: BillingDeps = {},
): Promise<AllocationPreview> {
  if (authorize(ctx, "payment.record") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const input = previewAllocationSchema.parse(rawInput);
  if (!UUID.test(input.residentId) || !UUID.test(input.propertyId)) throw notFound();
  authorize(ctx, "payment.record", { orgId: ctx.orgId, propertyId: input.propertyId });
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select r.id from residents r
         where r.id = ${input.residentId} and r.org_id = ${ctx.orgId}
           and exists (select 1 from stays s where s.resident_id = r.id and s.org_id = r.org_id
                        and s.property_id = ${input.propertyId} and s.kind = 'stay'
                        and s.billing_start is not null)`);
      if (!rows[0]) throw notFound();
      const open = await listOpenInvoices(tx, ctx.orgId, input.residentId, input.propertyId);
      const plan = splitAmount(open, input.amountPaise ?? 0, input.invoiceIds ?? []);
      return {
        openInvoices: open.map((invoice) => ({
          ...invoice,
          allocatedNowPaise:
            plan.allocations.find((a) => a.invoiceId === invoice.id)?.amountPaise ?? 0,
        })),
        creditPaise: plan.creditPaise,
      };
    },
    deps.database ?? db(),
  );
}

/**
 * `invoiceAllocations` (`ledger.view`): the payments applied to an invoice, for the invoice page.
 * Another organisation's invoice, an unknown id and a property outside the scope are `NOT_FOUND`.
 */
export async function invoiceAllocations(
  ctx: AuthzCtx,
  rawInput: { invoiceId: string },
  deps: BillingDeps = {},
): Promise<InvoiceAllocationView[]> {
  staffScope(ctx);
  if (!UUID.test(rawInput.invoiceId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ property_id: string }>(
        sql`select property_id from invoices where id = ${rawInput.invoiceId} and org_id = ${ctx.orgId}`,
      );
      if (!rows[0]) throw notFound();
      authorize(ctx, "ledger.view", { orgId: ctx.orgId, propertyId: rows[0].property_id });
      return listInvoiceAllocations(tx, rawInput.invoiceId);
    },
    deps.database ?? db(),
  );
}
