import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant, type Transaction } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { notFound } from "../inventory/common";
import { dateField, idField, pageSizeOf, UUID, type ExpensesDeps } from "./common";
import {
  EXPENSE_CATEGORY_VALUES,
  EXPENSE_MODE_VALUES,
  type ExpenseCategory,
  type ExpenseMode,
} from "./values";

/*
 * The expense list (F11.1, `report.finance`): filters, 20 per page in a stable order, and a total
 * of the filtered non-void rows. Written in the count/page/rows shape of `src/server/reports` so
 * the export reads the very same rows (AC13).
 */

export const VOIDED_FILTERS = ["exclude", "include", "only"] as const;

export const listExpensesSchema = z
  .strictObject({
    propertyId: idField.optional(),
    category: z
      .enum(EXPENSE_CATEGORY_VALUES, { error: "Pick a category from the list." })
      .optional(),
    mode: z.enum(EXPENSE_MODE_VALUES, { error: "Pick a mode from the list." }).optional(),
    from: dateField("the first date").optional(),
    to: dateField("the last date").optional(),
    voided: z.enum(VOIDED_FILTERS, { error: "Pick from the list." }).optional(),
    page: z.number().int().min(1).max(100_000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.from && value.to && value.from > value.to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "The last date is before the first." });
    }
  });

export type ExpenseFilters = Omit<z.output<typeof listExpensesSchema>, "page">;

export interface ExpenseRow {
  id: string;
  spentOn: string;
  propertyId: string;
  propertyName: string;
  category: ExpenseCategory;
  vendor: string;
  description: string | null;
  amountPaise: number;
  mode: ExpenseMode;
  /** The receipt's document id, when one is attached. */
  receiptDocumentId: string | null;
  voided: boolean;
  voidReason: string | null;
}

export interface ExpensePage {
  rows: ExpenseRow[];
  /** Rows the filters list (voided ones included when asked for). */
  total: number;
  page: number;
  pageSize: number;
  /** The total line: the filtered rows that are not void. */
  nonVoid: { count: number; paise: number };
}

/** The properties the caller may read expenses of; a named one outside the scope is NOT_FOUND. */
async function propertyScope(
  tx: Transaction,
  ctx: AuthzCtx,
  propertyId: string | undefined,
): Promise<SQL> {
  if (propertyId !== undefined) {
    if (!UUID.test(propertyId)) throw notFound();
    authorize(ctx, "report.finance", { orgId: ctx.orgId, propertyId });
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from properties where id = ${propertyId} and org_id = ${ctx.orgId}`,
    );
    if (rows.length === 0) throw notFound();
    return sql`e.property_id = ${propertyId}`;
  }
  return ctx.propertyScope === "all"
    ? sql`true`
    : inList(sql`e.property_id::text`, ctx.propertyScope);
}

function filterSql(scope: SQL, filters: ExpenseFilters): SQL {
  const voided = filters.voided ?? "exclude";
  return sql.join(
    [
      scope,
      filters.category ? sql`e.category = ${filters.category}` : sql`true`,
      filters.mode ? sql`e.mode = ${filters.mode}` : sql`true`,
      filters.from ? sql`e.spent_on >= ${filters.from}::date` : sql`true`,
      filters.to ? sql`e.spent_on <= ${filters.to}::date` : sql`true`,
      voided === "exclude"
        ? sql`e.voided_at is null`
        : voided === "only"
          ? sql`e.voided_at is not null`
          : sql`true`,
    ],
    sql` and `,
  );
}

interface RawRow extends Record<string, unknown> {
  id: string;
  spent_on: string;
  property_id: string;
  property_name: string;
  category: ExpenseCategory;
  vendor: string;
  description: string | null;
  amount_paise: string;
  mode: ExpenseMode;
  receipt_document_id: string | null;
  voided: boolean;
  void_reason: string | null;
}

const COLUMNS = sql`
  e.id, e.spent_on::text as spent_on, e.property_id, p.name as property_name, e.category,
  e.vendor, e.description, e.amount_paise::text as amount_paise, e.mode,
  e.receipt_document_id, (e.voided_at is not null) as voided, e.void_reason`;

function viewOf(row: RawRow): ExpenseRow {
  return {
    id: row.id,
    spentOn: row.spent_on,
    propertyId: row.property_id,
    propertyName: row.property_name,
    category: row.category,
    vendor: row.vendor,
    description: row.description,
    amountPaise: Number(row.amount_paise),
    mode: row.mode,
    receiptDocumentId: row.receipt_document_id,
    voided: row.voided,
    voidReason: row.void_reason,
  };
}

/** What the caller's filters list: its scope, validated filters and one snapshot. */
export async function expenseWhere(
  tx: Transaction,
  ctx: AuthzCtx,
  filters: ExpenseFilters,
): Promise<SQL> {
  return filterSql(await propertyScope(tx, ctx, filters.propertyId), filters);
}

export async function expensesCount(tx: Transaction, where: SQL): Promise<number> {
  const { rows } = await tx.execute<{ n: string }>(
    sql`select count(*)::text as n from expenses e where ${where}`,
  );
  return Number(rows[0]?.n ?? 0);
}

/** Stable order: date (newest first), then id. */
export async function expensesPage(
  tx: Transaction,
  where: SQL,
  offset: number,
  limit: number,
): Promise<ExpenseRow[]> {
  const { rows } = await tx.execute<RawRow>(sql`
    select ${COLUMNS}
      from expenses e join properties p on p.id = e.property_id and p.org_id = e.org_id
     where ${where}
     order by e.spent_on desc, e.id
     limit ${limit} offset ${offset}`);
  return (rows as RawRow[]).map(viewOf);
}

/**
 * `listExpenses` (`report.finance`, AC12): the expenses of the caller's properties, filtered by
 * property, category, mode, date range and void state (default: not void), 20 to a page. The
 * total line is the count and sum of the filtered rows that are not void. `from` after `to` →
 * `VALIDATION_FAILED`; a property outside the scope → `NOT_FOUND`.
 */
export async function listExpenses(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listExpensesSchema> = {},
  deps: ExpensesDeps = {},
): Promise<ExpensePage> {
  authorize(ctx, "report.finance");
  const { page: requested, ...filters } = listExpensesSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = requested ?? 1;
  return withTenant(
    ctx,
    async (tx) => {
      const where = await expenseWhere(tx, ctx, filters);
      const total = await expensesCount(tx, where);
      const rows = await expensesPage(tx, where, (page - 1) * pageSize, pageSize);
      const { rows: sums } = await tx.execute<{ n: string; paise: string }>(sql`
        select count(*)::text as n, coalesce(sum(e.amount_paise), 0)::text as paise
          from expenses e where ${where} and e.voided_at is null`);
      return {
        rows,
        total,
        page,
        pageSize,
        nonVoid: { count: Number(sums[0]?.n ?? 0), paise: Number(sums[0]?.paise ?? 0) },
      };
    },
    deps.database ?? db(),
    { readOnly: true, isolation: "repeatable read" },
  );
}
