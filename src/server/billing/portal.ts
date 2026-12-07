import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { amountDue } from "./balance";
import { UUID, notFound, type BillingDeps } from "./common";
import { invoiceDetail, invoiceIdSchema, type InvoiceDetail, type InvoiceSummary } from "./queries";

/*
 * What a resident reads of their own billing (FR-15, spec "Portal"): their invoices, newest
 * first, and one invoice with its lines and adjustments. `ledger.view` is ◐ for a resident:
 * ownership decides, so another resident's invoice is `NOT_FOUND`, like an unknown id.
 */

/** The resident record of the signed-in account, or a refusal for anyone but a resident. */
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

export type OwnInvoiceSummary = Omit<InvoiceSummary, "propertyId" | "residentId" | "residentName">;

/**
 * The resident's own invoices (`ledger.view` ◐), newest first: rent, deposit and one-off
 * invoices with their period, total, amount due, status and due date. Adjustments are shown on
 * the invoice they correct.
 */
export async function listOwnInvoices(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<OwnInvoiceSummary[]> {
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      const { rows } = await tx.execute<{
        id: string;
        number: string;
        kind: InvoiceSummary["kind"];
        status: InvoiceSummary["status"];
        property_name: string;
        period_start: string | null;
        issue_date: string;
        due_date: string;
        total_paise: string;
      }>(sql`
        select i.id, i.number, i.kind, i.status, p.name as property_name, i.period_start::text,
               i.issue_date::text, i.due_date::text, i.total_paise::text
          from invoices i join properties p on p.id = i.property_id and p.org_id = i.org_id
         where i.org_id = ${ctx.orgId} and i.resident_id = ${residentId} and i.kind <> 'adjustment'
         order by i.issue_date desc, i.id desc
         limit 200`);
      const due = await amountDue(
        tx,
        rows.map((row) => row.id),
      );
      return rows.map((row) => ({
        id: row.id,
        number: row.number,
        kind: row.kind,
        status: row.status,
        propertyName: row.property_name,
        periodStart: row.period_start,
        issueDate: row.issue_date,
        dueDate: row.due_date,
        totalPaise: Number(row.total_paise),
        amountDuePaise: due.get(row.id) ?? Number(row.total_paise),
        adjustsNumber: null,
      }));
    },
    deps.database ?? db(),
  );
}

/**
 * One of the resident's own invoices with its lines and adjustments (`ledger.view` ◐). Another
 * resident's, another organisation's and an unknown id are all `NOT_FOUND`. Staff-only notes
 * (a void's reason, corrections waiting for approval) are left out.
 */
export async function getOwnInvoice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof invoiceIdSchema>,
  deps: BillingDeps = {},
): Promise<InvoiceDetail> {
  const input = invoiceIdSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      if (!UUID.test(input.invoiceId)) throw notFound();
      const { rows } = await tx.execute<{ id: string }>(sql`
        select id from invoices
         where id = ${input.invoiceId} and org_id = ${ctx.orgId} and resident_id = ${residentId}`);
      if (!rows[0]) throw notFound();
      const detail = await invoiceDetail(tx, ctx, rows[0].id);
      return { ...detail, voidReason: null, pendingCorrections: [] };
    },
    deps.database ?? db(),
  );
}
