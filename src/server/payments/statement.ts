import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ADJUSTMENT_REASON_LABELS, INVOICE_KIND_LABELS } from "@/lib/billing/labels";
import { PAYMENT_METHOD_LABELS } from "@/lib/payments/labels";
import { UUID, notFound, pageSizeOf, type BillingDeps } from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";

/*
 * The resident ledger as a resident or staff member reads it (spec F9.1): one row per ledger
 * transaction of the resident, oldest first, with the change to dues and the running dues. It
 * reads only the ledger and the numbers of its sources, never recomputing from invoices, so a
 * mismatch shows up in the invariant helper rather than being hidden here. A void and a reversal
 * are rows of their own that name the row they undo; the original stays as it was.
 */

export interface StatementRow {
  transactionId: string;
  at: Date;
  type: string;
  description: string;
  /** The change to dues (Σ `receivable` entries); negative lowers them. */
  changePaise: number;
  /** The dues after this row. */
  runningPaise: number;
  /** The row this one undoes (a void or a reversal), by ledger transaction id. */
  reversesTransactionId: string | null;
  link: { kind: "invoice" | "payment"; id: string } | null;
}

export interface Statement {
  rows: StatementRow[];
  /** The dues carried into the first row of this page. */
  openingPaise: number;
  /** All the resident's dues: Σ `receivable`; negative is advance credit. */
  duesPaise: number;
  /** Deposit held, apart from dues: -Σ `deposit_liability`. */
  depositHeldPaise: number;
  total: number;
  page: number;
  pageSize: number;
}

/** The statement of a resident, inside a tenant transaction (the caller has authorised it). */
export async function statementPage(
  tx: Transaction,
  orgId: string,
  residentId: string,
  page: number,
  pageSize: number,
): Promise<Statement> {
  const { rows } = await tx.execute<{
    id: string;
    type: string;
    source_type: string;
    source_id: string;
    reverses: string | null;
    created_at: Date | string;
    change: string;
    running: string;
    total: string;
    invoice_number: string | null;
    invoice_kind: keyof typeof INVOICE_KIND_LABELS | null;
    adjustment_reason: keyof typeof ADJUSTMENT_REASON_LABELS | null;
    receipt_number: string | null;
    method: keyof typeof PAYMENT_METHOD_LABELS | null;
  }>(sql`
    with t as (
      select lt.id, lt.type, lt.source_type, lt.source_id,
             lt.reverses_transaction_id as reverses, lt.created_at,
             coalesce(sum(le.amount_paise) filter (where le.account = 'receivable'), 0) as change
        from ledger_transactions lt
        join ledger_entries le on le.transaction_id = lt.id and le.org_id = lt.org_id
       where lt.org_id = ${orgId} and lt.resident_id = ${residentId}
       group by lt.id
    ), r as (
      select t.*, sum(t.change) over (order by t.created_at, t.id) as running,
             count(*) over () as total
        from t
    )
    select r.id, r.type, r.source_type, r.source_id, r.reverses, r.created_at,
           r.change::text, r.running::text, r.total::text,
           i.number as invoice_number, i.kind as invoice_kind, i.adjustment_reason,
           p.receipt_number, p.method
      from r
      left join invoices i on r.source_type = 'invoice' and i.id = r.source_id
      left join payments p on r.source_type = 'payment' and p.id = r.source_id
     order by r.created_at, r.id
     limit ${pageSize} offset ${(page - 1) * pageSize}`);
  const { rows: totals } = await tx.execute<{ dues: string; deposit: string }>(sql`
    select coalesce(sum(amount_paise) filter (where account = 'receivable'), 0)::text as dues,
           (-coalesce(sum(amount_paise) filter (where account = 'deposit_liability'), 0))::text as deposit
      from ledger_entries where org_id = ${orgId} and resident_id = ${residentId}`);
  const first = rows[0];
  return {
    rows: rows.map((row) => ({
      transactionId: row.id,
      at: new Date(row.created_at),
      type: row.type,
      description: describe(row),
      changePaise: Number(row.change),
      runningPaise: Number(row.running),
      reversesTransactionId: row.reverses,
      link:
        row.source_type === "invoice" || row.source_type === "payment"
          ? { kind: row.source_type, id: row.source_id }
          : null,
    })),
    openingPaise: first ? Number(first.running) - Number(first.change) : 0,
    duesPaise: Number(totals[0]!.dues),
    depositHeldPaise: Number(totals[0]!.deposit),
    total: first ? Number(first.total) : 0,
    page,
    pageSize,
  };
}

function describe(row: {
  type: string;
  source_type: string;
  invoice_number: string | null;
  invoice_kind: keyof typeof INVOICE_KIND_LABELS | null;
  adjustment_reason: keyof typeof ADJUSTMENT_REASON_LABELS | null;
  receipt_number: string | null;
  method: keyof typeof PAYMENT_METHOD_LABELS | null;
}): string {
  if (row.source_type === "payment") {
    const method = row.method ? PAYMENT_METHOD_LABELS[row.method] : "Payment";
    return row.type === "reversal"
      ? `Payment ${row.receipt_number} reversed`
      : `Payment ${row.receipt_number} (${method})`;
  }
  if (row.source_type === "invoice" && row.invoice_number) {
    const kind = row.invoice_kind ? INVOICE_KIND_LABELS[row.invoice_kind] : "Invoice";
    if (row.type === "reversal") return `Void of ${row.invoice_number}`;
    if (row.invoice_kind === "adjustment" && row.adjustment_reason) {
      return `${row.invoice_number}: ${ADJUSTMENT_REASON_LABELS[row.adjustment_reason]}`;
    }
    return `${row.invoice_number}: ${kind}`;
  }
  return row.type;
}

export const statementSchema = z.strictObject({
  residentId: z.string().max(64),
  page: z.number().int().min(1).max(100_000).optional(),
});

/**
 * `residentStatement` (`ledger.view`, AC10): a resident's ledger for staff, 20 rows a page with
 * the opening balance carried. A resident outside the caller's property scope (no stay or invoice
 * in a property of the scope), another organisation's and an unknown id are `NOT_FOUND`.
 */
export async function residentStatement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof statementSchema>,
  deps: BillingDeps = {},
): Promise<Statement & { residentName: string }> {
  if (authorize(ctx, "ledger.view") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const input = statementSchema.parse(rawInput);
  if (!UUID.test(input.residentId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const scope =
        ctx.propertyScope === "all"
          ? sql`true`
          : sql`exists (select 1 from (
                select property_id from stays where org_id = r.org_id and resident_id = r.id
                union select property_id from invoices where org_id = r.org_id and resident_id = r.id
                union select property_id from payments where org_id = r.org_id and resident_id = r.id
              ) p where ${inList(sql`p.property_id::text`, ctx.propertyScope)})`;
      const { rows } = await tx.execute<{ full_name: string }>(sql`
        select r.full_name from residents r
         where r.id = ${input.residentId} and r.org_id = ${ctx.orgId} and ${scope}`);
      if (!rows[0]) throw notFound();
      const statement = await statementPage(
        tx,
        ctx.orgId,
        input.residentId,
        input.page ?? 1,
        pageSizeOf(deps),
      );
      return { ...statement, residentName: rows[0].full_name };
    },
    deps.database ?? db(),
  );
}
