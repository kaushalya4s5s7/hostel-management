import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { INVOICE_KIND_VALUES, INVOICE_STATUS_VALUES, CYCLE_RUN_STATUS_VALUES } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { roleAllows } from "../identity/permissions";
import { amountDue } from "./balance";
import { clockOf, dateField, loadInvoice, loadRun, pageSizeOf, type BillingDeps } from "./common";

/*
 * Staff reads of billing (spec "Screens"): the invoice list, one invoice, the runs and the
 * summary tiles. Every read is `ledger.view` inside the caller's property scope; a resident
 * reads only their own invoices, through the portal queries.
 */

/** The staff-only guard of the list reads: a resident's ◐ is not the whole ledger. */
function staffScope(ctx: AuthzCtx, column: SQL = sql`i.property_id`): SQL {
  if (authorize(ctx, "ledger.view") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  return ctx.propertyScope === "all" ? sql`true` : inList(sql`${column}::text`, ctx.propertyScope);
}

export const listInvoicesSchema = z.strictObject({
  propertyId: z.uuid({ error: "Pick a property from the list." }).optional(),
  residentId: z.uuid({ error: "Pick a resident from the list." }).optional(),
  periodStart: dateField("the period").optional(),
  kind: z.enum(INVOICE_KIND_VALUES, { error: "Pick a kind from the list." }).optional(),
  status: z.enum(INVOICE_STATUS_VALUES, { error: "Pick a status from the list." }).optional(),
  resident: z.string().trim().max(80).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface InvoiceSummary {
  id: string;
  number: string;
  kind: (typeof INVOICE_KIND_VALUES)[number];
  status: (typeof INVOICE_STATUS_VALUES)[number];
  propertyId: string;
  propertyName: string;
  residentId: string;
  residentName: string;
  periodStart: string | null;
  issueDate: string;
  dueDate: string;
  totalPaise: number;
  amountDuePaise: number;
  /** For an adjustment: the number of the invoice it adjusts. */
  adjustsNumber: string | null;
}

export interface InvoicePage {
  invoices: InvoiceSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * `listInvoices` (`ledger.view`, AC22): the invoices of the caller's properties, newest first
 * in a stable order (issue date, then id), filtered by property, period, kind, status and a
 * resident's name, one page at a time. A malformed filter is `VALIDATION_FAILED`.
 */
export async function listInvoices(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listInvoicesSchema> = {},
  deps: BillingDeps = {},
): Promise<InvoicePage> {
  const scope = staffScope(ctx);
  const input = listInvoicesSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const where = sql.join(
    [
      sql`i.org_id = ${ctx.orgId}`,
      scope,
      input.propertyId ? sql`i.property_id = ${input.propertyId}` : sql`true`,
      input.residentId ? sql`i.resident_id = ${input.residentId}` : sql`true`,
      input.periodStart ? sql`i.period_start = ${input.periodStart}` : sql`true`,
      input.kind ? sql`i.kind = ${input.kind}` : sql`true`,
      input.status ? sql`i.status = ${input.status}` : sql`true`,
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
        select count(*)::text as n from invoices i
          join residents r on r.id = i.resident_id and r.org_id = i.org_id
         where ${where}`);
      const { rows } = await tx.execute<{
        id: string;
        number: string;
        kind: InvoiceSummary["kind"];
        status: InvoiceSummary["status"];
        property_id: string;
        property_name: string;
        resident_id: string;
        resident_name: string;
        period_start: string | null;
        issue_date: string;
        due_date: string;
        total_paise: string;
        adjusts_number: string | null;
      }>(sql`
        select i.id, i.number, i.kind, i.status, i.property_id, p.name as property_name,
               i.resident_id, r.full_name as resident_name, i.period_start::text,
               i.issue_date::text, i.due_date::text, i.total_paise::text,
               a.number as adjusts_number
          from invoices i
          join properties p on p.id = i.property_id and p.org_id = i.org_id
          join residents r on r.id = i.resident_id and r.org_id = i.org_id
          left join invoices a on a.id = i.adjusts_invoice_id and a.org_id = i.org_id
         where ${where}
         order by i.issue_date desc, i.id desc
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      const due = await amountDue(
        tx,
        rows.map((row) => row.id),
      );
      return {
        invoices: rows.map((row) => ({
          id: row.id,
          number: row.number,
          kind: row.kind,
          status: row.status,
          propertyId: row.property_id,
          propertyName: row.property_name,
          residentId: row.resident_id,
          residentName: row.resident_name,
          periodStart: row.period_start,
          issueDate: row.issue_date,
          dueDate: row.due_date,
          totalPaise: Number(row.total_paise),
          amountDuePaise: due.get(row.id) ?? Number(row.total_paise),
          adjustsNumber: row.adjusts_number,
        })),
        total: Number(counted[0]?.n ?? 0),
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export const invoiceIdSchema = z.strictObject({ invoiceId: z.string().max(64) });

export interface InvoiceLineView {
  id: string;
  kind: string;
  description: string;
  amountPaise: number;
  periodFrom: string | null;
  periodTo: string | null;
  capped: boolean;
}

export interface AdjustmentView {
  id: string;
  number: string;
  reason: "manual" | "stay_credit" | "late_fee";
  status: (typeof INVOICE_STATUS_VALUES)[number];
  totalPaise: number;
  issueDate: string;
}

export interface InvoiceDetail extends Omit<InvoiceSummary, "adjustsNumber"> {
  snapshot: InvoiceSnapshot;
  lines: InvoiceLineView[];
  adjustments: AdjustmentView[];
  adjustsInvoiceId: string | null;
  adjustsNumber: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  cycleRunId: string | null;
  lateFeePaise: number;
  lateFeeFrom: string | null;
  /** The invoice's total plus its live adjustments. */
  adjustedTotalPaise: number;
  /** Corrections of this invoice waiting for a second approver. */
  pendingCorrections: {
    id: string;
    kind: "adjustment" | "void";
    amountPaise: number;
    reason: string;
  }[];
  can: { adjust: boolean; void: boolean };
}

/** The lines, adjustments and amount due of one invoice (`ledger.view`, AC22). */
export async function getInvoice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof invoiceIdSchema>,
  deps: BillingDeps = {},
): Promise<InvoiceDetail> {
  const input = invoiceIdSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const invoice = await loadInvoice(tx, ctx, "ledger.view", input.invoiceId);
      return invoiceDetail(tx, ctx, invoice.id);
    },
    deps.database ?? db(),
  );
}

export async function invoiceDetail(
  tx: Transaction,
  ctx: AuthzCtx,
  invoiceId: string,
): Promise<InvoiceDetail> {
  const { rows } = await tx.execute<{
    id: string;
    number: string;
    kind: InvoiceSummary["kind"];
    status: InvoiceSummary["status"];
    property_id: string;
    property_name: string;
    resident_id: string;
    resident_name: string;
    period_start: string | null;
    issue_date: string;
    due_date: string;
    total_paise: string;
    snapshot: InvoiceSnapshot;
    adjusts_invoice_id: string | null;
    adjusts_number: string | null;
    voided_at: string | null;
    void_reason: string | null;
    cycle_run_id: string | null;
    late_fee_paise: string;
    late_fee_from: string | null;
  }>(sql`
    select i.id, i.number, i.kind, i.status, i.property_id, p.name as property_name,
           i.resident_id, r.full_name as resident_name, i.period_start::text,
           i.issue_date::text, i.due_date::text, i.total_paise::text, i.snapshot,
           i.adjusts_invoice_id, a.number as adjusts_number, i.voided_at, i.void_reason,
           i.cycle_run_id, i.late_fee_paise::text, i.late_fee_from::text
      from invoices i
      join properties p on p.id = i.property_id and p.org_id = i.org_id
      join residents r on r.id = i.resident_id and r.org_id = i.org_id
      left join invoices a on a.id = i.adjusts_invoice_id and a.org_id = i.org_id
     where i.id = ${invoiceId} and i.org_id = ${ctx.orgId}`);
  const row = rows[0]!;
  const lines = await tx.execute<{
    id: string;
    kind: string;
    description: string;
    amount_paise: string;
    period_from: string | null;
    period_to: string | null;
    capped: boolean;
  }>(sql`
    select id, kind, description, amount_paise::text, period_from::text, period_to::text, capped
      from invoice_lines where invoice_id = ${invoiceId} and org_id = ${ctx.orgId}
     order by position`);
  const adjustments = await tx.execute<{
    id: string;
    number: string;
    adjustment_reason: AdjustmentView["reason"];
    status: AdjustmentView["status"];
    total_paise: string;
    issue_date: string;
  }>(sql`
    select id, number, adjustment_reason, status, total_paise::text, issue_date::text
      from invoices where adjusts_invoice_id = ${invoiceId} and org_id = ${ctx.orgId}
     order by number`);
  const due = await amountDue(tx, [invoiceId]);
  const pending = await tx.execute<{
    id: string;
    kind: "adjustment" | "void";
    amount_paise: string;
    reason: string;
  }>(sql`
    select id, kind, amount_paise::text, reason from invoice_corrections
     where invoice_id = ${invoiceId} and org_id = ${ctx.orgId} and status = 'pending_approval'
     order by created_at, id`);
  const adjusted =
    Number(row.total_paise) +
    adjustments.rows
      .filter((a) => a.status !== "void")
      .reduce((sum, a) => sum + Number(a.total_paise), 0);
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    status: row.status,
    propertyId: row.property_id,
    propertyName: row.property_name,
    residentId: row.resident_id,
    residentName: row.resident_name,
    periodStart: row.period_start,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    totalPaise: Number(row.total_paise),
    amountDuePaise: due.get(invoiceId) ?? Number(row.total_paise),
    snapshot: row.snapshot,
    lines: lines.rows.map((line) => ({
      id: line.id,
      kind: line.kind,
      description: line.description,
      amountPaise: Number(line.amount_paise),
      periodFrom: line.period_from,
      periodTo: line.period_to,
      capped: line.capped,
    })),
    adjustments: adjustments.rows.map((adjustment) => ({
      id: adjustment.id,
      number: adjustment.number,
      reason: adjustment.adjustment_reason,
      status: adjustment.status,
      totalPaise: Number(adjustment.total_paise),
      issueDate: adjustment.issue_date,
    })),
    adjustsInvoiceId: row.adjusts_invoice_id,
    adjustsNumber: row.adjusts_number,
    voidedAt: row.voided_at === null ? null : new Date(row.voided_at),
    voidReason: row.void_reason,
    cycleRunId: row.cycle_run_id,
    lateFeePaise: Number(row.late_fee_paise),
    lateFeeFrom: row.late_fee_from,
    adjustedTotalPaise: adjusted,
    pendingCorrections: pending.rows.map((c) => ({
      id: c.id,
      kind: c.kind,
      amountPaise: Number(c.amount_paise),
      reason: c.reason,
    })),
    can: {
      adjust:
        roleAllows(ctx.role, "billing.adjust") &&
        row.status !== "void" &&
        (row.kind === "cycle" || row.kind === "adhoc"),
      void: roleAllows(ctx.role, "billing.adjust") && row.status !== "void",
    },
  };
}

export interface RunView {
  id: string;
  propertyId: string;
  propertyName: string;
  periodStart: string;
  status: (typeof CYCLE_RUN_STATUS_VALUES)[number];
  pass: number;
  residentsExamined: number;
  invoicesIssued: number;
  creditsIssued: number;
  totalPaise: number;
  lastError: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

const RUN_COLUMNS = sql`
  r.id, r.property_id, p.name as property_name, r.period_start::text, r.status, r.pass,
  r.residents_examined, r.invoices_issued, r.credits_issued, r.total_paise::text,
  r.last_error, r.created_at, r.finished_at`;

type RunRow = {
  id: string;
  property_id: string;
  property_name: string;
  period_start: string;
  status: RunView["status"];
  pass: number;
  residents_examined: number;
  invoices_issued: number;
  credits_issued: number;
  total_paise: string;
  last_error: string | null;
  created_at: string;
  finished_at: string | null;
};

function runView(row: RunRow): RunView {
  return {
    id: row.id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    periodStart: row.period_start,
    status: row.status,
    pass: row.pass,
    residentsExamined: row.residents_examined,
    invoicesIssued: row.invoices_issued,
    creditsIssued: row.credits_issued,
    totalPaise: Number(row.total_paise),
    lastError: row.last_error,
    createdAt: new Date(row.created_at),
    finishedAt: row.finished_at === null ? null : new Date(row.finished_at),
  };
}

/** The latest run of each property in the caller's scope (`ledger.view`). */
export async function listLatestRuns(ctx: AuthzCtx, deps: BillingDeps = {}): Promise<RunView[]> {
  const scope = staffScope(ctx, sql`r.property_id`);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<RunRow>(sql`
        select distinct on (r.property_id) ${RUN_COLUMNS}
          from cycle_runs r join properties p on p.id = r.property_id and p.org_id = r.org_id
         where r.org_id = ${ctx.orgId} and ${scope}
         order by r.property_id, r.period_start desc`);
      return rows.map(runView);
    },
    deps.database ?? db(),
  );
}

/** One run with its progress (`ledger.view`; `NOT_FOUND` outside the caller's scope). */
export async function getRun(
  ctx: AuthzCtx,
  rawInput: { runId: string },
  deps: BillingDeps = {},
): Promise<RunView & { canRun: boolean }> {
  return withTenant(
    ctx,
    async (tx) => {
      const run = await loadRun(tx, ctx, "ledger.view", rawInput.runId);
      const { rows } = await tx.execute<RunRow>(sql`
        select ${RUN_COLUMNS}
          from cycle_runs r join properties p on p.id = r.property_id and p.org_id = r.org_id
         where r.id = ${run.id} and r.org_id = ${ctx.orgId}`);
      return { ...runView(rows[0]!), canRun: roleAllows(ctx.role, "billing.run") };
    },
    deps.database ?? db(),
  );
}

export interface BillingSummary {
  invoicedThisMonthPaise: number;
  invoicesIssuedThisMonth: number;
  correctionsPending: number;
}

/** The three tiles of the Billing page, over the caller's properties (`ledger.view`). */
export async function billingSummary(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<BillingSummary> {
  const scope = staffScope(ctx);
  const monthStart = `${propertyDate(clockOf(deps).now(), DEFAULT_TIME_ZONE).slice(0, 8)}01`;
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ total: string; n: string }>(sql`
        select coalesce(sum(i.total_paise), 0)::text as total, count(*)::text as n
          from invoices i
         where i.org_id = ${ctx.orgId} and ${scope} and i.status <> 'void'
           and i.kind <> 'adjustment' and i.issue_date >= ${monthStart}`);
      const { rows: pending } = await tx.execute<{ n: string }>(sql`
        select count(*)::text as n
          from invoice_corrections c
          join invoices i on i.id = c.invoice_id and i.org_id = c.org_id
         where c.org_id = ${ctx.orgId} and c.status = 'pending_approval' and ${scope}`);
      return {
        invoicedThisMonthPaise: Number(rows[0]?.total ?? 0),
        invoicesIssuedThisMonth: Number(rows[0]?.n ?? 0),
        correctionsPending: Number(pending[0]?.n ?? 0),
      };
    },
    deps.database ?? db(),
  );
}

export interface BillingProperty {
  id: string;
  name: string;
  status: "active" | "archived";
  timezone: string;
  billingDay: number;
  graceDays: number;
  lateFeePaise: number;
  cycleStartMonth: number;
}

/**
 * The properties of the caller's scope with what billing needs of each: its billing day, grace
 * days, late fee, time zone and cycle start month (`ledger.view`). Name order.
 */
export async function listBillingProperties(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<BillingProperty[]> {
  const scope = staffScope(ctx, sql`p.id`);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        name: string;
        status: "active" | "archived";
        timezone: string;
        billing_day: number;
        grace_days: number;
        late_fee_paise: string;
        cycle_start_month: number | null;
      }>(sql`
        select p.id, p.name, p.status, p.timezone, p.billing_day, p.grace_days,
               p.late_fee_paise::text, s.cycle_start_month
          from properties p
          left join billing_settings s on s.property_id = p.id and s.org_id = p.org_id
         where p.org_id = ${ctx.orgId} and ${scope}
         order by lower(p.name), p.id`);
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        status: row.status,
        timezone: row.timezone,
        billingDay: row.billing_day,
        graceDays: row.grace_days,
        lateFeePaise: Number(row.late_fee_paise),
        cycleStartMonth: row.cycle_start_month ?? 1,
      }));
    },
    deps.database ?? db(),
  );
}

export interface PendingCorrectionView {
  id: string;
  kind: "adjustment" | "void";
  lineKind: "rent" | "fee" | "extra" | null;
  /** An adjustment's signed amount; a void's is the invoice's total. */
  amountPaise: number;
  reason: string;
  invoiceId: string;
  invoiceNumber: string;
  residentName: string;
  propertyName: string;
  requestedBy: string;
  requestedByName: string;
  requestedAt: Date;
}

/**
 * The corrections waiting for a second approver in the caller's properties (`billing.adjust`),
 * oldest first: what the Approvals page lists.
 */
export async function listPendingCorrections(
  ctx: AuthzCtx,
  deps: BillingDeps = {},
): Promise<PendingCorrectionView[]> {
  if (authorize(ctx, "billing.adjust") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const scope = staffScope(ctx);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        kind: "adjustment" | "void";
        line_kind: "rent" | "fee" | "extra" | null;
        amount_paise: string;
        reason: string;
        invoice_id: string;
        invoice_number: string;
        resident_name: string;
        property_name: string;
        requested_by: string;
        requested_by_name: string;
        created_at: string;
      }>(sql`
        select c.id, c.kind, c.line_kind, c.amount_paise::text, c.reason, c.invoice_id,
               i.number as invoice_number, r.full_name as resident_name,
               p.name as property_name, c.requested_by, u.name as requested_by_name, c.created_at
          from invoice_corrections c
          join invoices i on i.id = c.invoice_id and i.org_id = c.org_id
          join residents r on r.id = i.resident_id and r.org_id = i.org_id
          join properties p on p.id = i.property_id and p.org_id = i.org_id
          join "user" u on u.id = c.requested_by
         where c.org_id = ${ctx.orgId} and c.status = 'pending_approval' and ${scope}
         order by c.created_at, c.id`);
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        lineKind: row.line_kind,
        amountPaise: Number(row.amount_paise),
        reason: row.reason,
        invoiceId: row.invoice_id,
        invoiceNumber: row.invoice_number,
        residentName: row.resident_name,
        propertyName: row.property_name,
        requestedBy: row.requested_by,
        requestedByName: row.requested_by_name,
        requestedAt: new Date(row.created_at),
      }));
    },
    deps.database ?? db(),
  );
}
