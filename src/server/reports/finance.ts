import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { dateField, validation } from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { EXPENSE_CATEGORY_VALUES } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { notFound, UUID } from "../inventory/common";
import { clockOf, rowsOf, type ReportsDeps } from "./common";

/*
 * The finance report (F11, dashboard-and-reports part 2, AC21 to AC24): for a date range and a
 * property filter, income as it was billed (accrual), money as it came in (cash), dues, deposits
 * and expenses, all read from one read-only REPEATABLE READ snapshot. Every figure is the sum of
 * the rows of its own drill-down (`financeRows`), because both come from the same SQL.
 *
 * Definitions (doc 01 A138):
 * - A ledger transaction's date is its `created_at` in its property's time zone.
 * - Its property is its source's (invoice, payment, settlement, a provider settlement's matched
 *   payment), else the resident's latest stay's.
 * - Income never includes a deposit posting or an `opening_balance` transaction (or the reversal
 *   of one).
 * - Cash never includes a payment of method `opening_balance`: that money was received before
 *   the cutover, outside this system.
 * - A payment's money is split by where it sits: its live allocations (for a reversed payment,
 *   the allocations its reversal released) to deposit invoices are deposits, to other invoices
 *   rent and fees, and the rest is advance credit. A reversal subtracts the same split in the
 *   period it was posted in.
 */

export const FINANCE_MAX_DAYS = 366;

const financeFiltersShape = z.strictObject({
  from: dateField("the first date"),
  to: dateField("the last date"),
  propertyId: z.string().max(64).optional(),
});

export type FinanceFilters = z.output<typeof financeFiltersShape>;

const DAY_MS = 86_400_000;

/** Validates the filters: both dates, `from <= to`, at most 366 days. `VALIDATION_FAILED` otherwise. */
export function parseFinanceFilters(raw: unknown): FinanceFilters {
  const parsed = financeFiltersShape.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw validation(String(issue?.path[0] ?? "from"), issue?.message ?? "Check the dates.");
  }
  const { from, to } = parsed.data;
  if (from > to) throw validation("to", "The last date is before the first.");
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (days > FINANCE_MAX_DAYS) {
    throw validation("to", `Pick a range of at most ${FINANCE_MAX_DAYS} days.`);
  }
  return parsed.data;
}

/** The export catalogue's schema: the same rules, as a Zod type. */
export const financeFiltersSchema = financeFiltersShape.superRefine((value, ctx) => {
  if (value.from > value.to) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "The last date is before the first." });
    return;
  }
  const days =
    (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / DAY_MS + 1;
  if (days > FINANCE_MAX_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["to"],
      message: `Pick a range of at most ${FINANCE_MAX_DAYS} days.`,
    });
  }
});

export interface FinanceReport {
  from: string;
  to: string;
  /** The instant the report was computed at (ISO). */
  asOf: string;
  accrual: {
    rentPaise: number;
    feesPaise: number;
    deductionsPaise: number;
    incomePaise: number;
    netPaise: number;
  };
  cash: {
    rentAndFeesPaise: number;
    depositsPaise: number;
    advanceCreditPaise: number;
    receivedPaise: number;
    refundsPaise: number;
    netPaise: number;
  };
  dues: { receivablePaise: number };
  deposits: { collectedPaise: number; heldPaise: number };
  expenses: {
    byCategory: { category: (typeof EXPENSE_CATEGORY_VALUES)[number]; paise: number }[];
    operatingPaise: number;
    providerFeesPaise: number;
    totalPaise: number;
  };
}

/** One ledger transaction that carries income. */
export interface IncomeRow {
  transactionId: string;
  postedOn: string;
  type: string;
  memo: string | null;
  rentPaise: number;
  feesPaise: number;
  deductionsPaise: number;
}

/** A payment received in the range (positive), or its reversal posted in the range (negative). */
export interface PaymentRow {
  paymentId: string;
  on: string;
  entry: "received" | "reversed";
  receiptNumber: string | null;
  method: string;
  amountPaise: number;
  rentAndFeesPaise: number;
  depositsPaise: number;
  advanceCreditPaise: number;
}

export interface RefundRow {
  transactionId: string;
  postedOn: string;
  residentId: string | null;
  amountPaise: number;
}

export interface ProviderFeeRow {
  transactionId: string;
  postedOn: string;
  amountPaise: number;
}

/** One resident's balances at the end of `to`. */
export interface BalanceRow {
  residentId: string | null;
  residentName: string | null;
  receivablePaise: number;
  depositHeldPaise: number;
}

export interface ExpenseCategoryRow {
  category: (typeof EXPENSE_CATEGORY_VALUES)[number];
  paise: number;
}

export interface FinanceRowsByKind {
  income: IncomeRow[];
  payments: PaymentRow[];
  refunds: RefundRow[];
  providerFees: ProviderFeeRow[];
  balances: BalanceRow[];
  expenses: ExpenseCategoryRow[];
}

export type FinanceRowKind = keyof FinanceRowsByKind;

const snapshot = { readOnly: true, isolation: "repeatable read" } as const;

/**
 * The properties the report covers, as a condition on a property id column. A named property
 * outside the scope or of another organisation is `NOT_FOUND`. Archived properties count: the
 * money they took is still the organisation's.
 */
async function propertyCondition(
  tx: Transaction,
  ctx: AuthzCtx,
  propertyId: string | undefined,
): Promise<(column: SQL) => SQL> {
  if (propertyId !== undefined) {
    if (!UUID.test(propertyId)) throw notFound();
    authorize(ctx, "report.finance", { orgId: ctx.orgId, propertyId });
    const found = await rowsOf<{ id: string }>(
      tx,
      sql`select id from properties where id = ${propertyId} and org_id = ${ctx.orgId}`,
    );
    if (found.length === 0) throw notFound();
    return (column) => sql`${column} = ${propertyId}`;
  }
  if (ctx.propertyScope === "all") return () => sql`true`;
  const scope = ctx.propertyScope;
  return (column) => inList(sql`${column}::text`, scope);
}

/**
 * Every ledger transaction of the organisation with its property (AC23) and its date in that
 * property's time zone. `opening` marks an `opening_balance` transaction or the reversal of one.
 */
function ledgerCte(orgId: string): SQL {
  return sql`
    lt as (
      select t.id, t.type, t.memo, t.resident_id, t.created_at,
             a.property_id,
             ((t.created_at at time zone coalesce(p.timezone, ${DEFAULT_TIME_ZONE}))::date) as posted_on,
             (t.type = 'opening_balance' or coalesce(orig.type = 'opening_balance', false)) as opening
        from ledger_transactions t
        left join ledger_transactions orig
               on orig.id = t.reverses_transaction_id and orig.org_id = t.org_id
        left join invoices i
               on t.source_type = 'invoice' and i.id = t.source_id and i.org_id = t.org_id
        left join payments pay
               on t.source_type = 'payment' and pay.id = t.source_id and pay.org_id = t.org_id
        left join settlements st
               on t.source_type = 'settlement' and st.id = t.source_id and st.org_id = t.org_id
        left join provider_settlements ps
               on t.source_type = 'provider_settlement' and ps.id = t.source_id
              and ps.org_id = t.org_id
        left join payments ppay on ppay.id = ps.matched_payment_id and ppay.org_id = t.org_id
        left join lateral (
               select s.property_id from stays s
                where s.resident_id = t.resident_id and s.org_id = t.org_id
                order by s.created_at desc, s.id limit 1) latest on true
        cross join lateral (
               select coalesce(i.property_id, pay.property_id, st.property_id, ppay.property_id,
                               latest.property_id) as property_id) a
        left join properties p on p.id = a.property_id and p.org_id = t.org_id
       where t.org_id = ${orgId}
    )`;
}

interface Reader {
  tx: Transaction;
  orgId: string;
  from: string;
  to: string;
  inScope: (column: SQL) => SQL;
}

async function incomeRows(r: Reader): Promise<IncomeRow[]> {
  const rows = await rowsOf<{
    id: string;
    posted_on: string;
    type: string;
    memo: string | null;
    rent: string;
    fees: string;
    deductions: string;
  }>(
    r.tx,
    sql`
      with ${ledgerCte(r.orgId)}
      select lt.id, lt.posted_on::text as posted_on, lt.type, lt.memo,
             (-coalesce(sum(e.amount_paise) filter (where e.account = 'revenue_rent'), 0))::text as rent,
             (-coalesce(sum(e.amount_paise) filter (where e.account = 'revenue_fees'), 0))::text as fees,
             (-coalesce(sum(e.amount_paise) filter (where e.account = 'revenue_deductions'), 0))::text as deductions
        from lt
        join ledger_entries e on e.transaction_id = lt.id and e.org_id = ${r.orgId}
       where e.account in ('revenue_rent', 'revenue_fees', 'revenue_deductions')
         and not lt.opening
         and lt.posted_on between ${r.from}::date and ${r.to}::date
         and ${r.inScope(sql`lt.property_id`)}
       group by lt.id, lt.posted_on, lt.type, lt.memo, lt.created_at
       order by lt.posted_on, lt.created_at, lt.id`,
  );
  return rows.map((row) => ({
    transactionId: row.id,
    postedOn: row.posted_on,
    type: row.type,
    memo: row.memo,
    rentPaise: Number(row.rent),
    feesPaise: Number(row.fees),
    deductionsPaise: Number(row.deductions),
  }));
}

async function paymentRows(r: Reader): Promise<PaymentRow[]> {
  const rows = await rowsOf<{
    id: string;
    on: string;
    entry: "received" | "reversed";
    receipt_number: string | null;
    method: string;
    amount: string;
    deposits: string;
    other: string;
  }>(
    r.tx,
    sql`
      with split as (
        select pay.id, pay.receipt_number, pay.method, pay.amount_paise, pay.received_on,
               pay.status, pay.created_at,
               ((pay.reversed_at at time zone coalesce(p.timezone, ${DEFAULT_TIME_ZONE}))::date) as reversed_on,
               coalesce(sum(pa.amount_paise) filter (where i.kind = 'deposit'), 0) as deposits,
               coalesce(sum(pa.amount_paise) filter (where i.kind <> 'deposit'), 0) as other
          from payments pay
          join properties p on p.id = pay.property_id and p.org_id = pay.org_id
          left join payment_allocations pa
                 on pa.payment_id = pay.id and pa.org_id = pay.org_id
                and (pa.released_at is null or pa.release_reason = 'payment_reversed')
          left join invoices i on i.id = pa.invoice_id and i.org_id = pa.org_id
         where pay.org_id = ${r.orgId}
           and pay.status in ('succeeded', 'reversed')
           and pay.method <> 'opening_balance'
           and ${r.inScope(sql`pay.property_id`)}
         group by pay.id, p.timezone
      )
      select id, received_on::text as "on", 'received' as entry, receipt_number, method,
             amount_paise::text as amount, deposits::text as deposits, other::text as other,
             created_at
        from split
       where received_on between ${r.from}::date and ${r.to}::date
      union all
      select id, reversed_on::text as "on", 'reversed' as entry, receipt_number, method,
             (-amount_paise)::text as amount, (-deposits)::text as deposits, (-other)::text as other,
             created_at
        from split
       where status = 'reversed' and reversed_on between ${r.from}::date and ${r.to}::date
       order by "on", created_at, id, entry`,
  );
  return rows.map((row) => {
    const amount = Number(row.amount);
    const deposits = Number(row.deposits);
    const other = Number(row.other);
    return {
      paymentId: row.id,
      on: row.on,
      entry: row.entry,
      receiptNumber: row.receipt_number,
      method: row.method,
      amountPaise: amount,
      rentAndFeesPaise: other,
      depositsPaise: deposits,
      advanceCreditPaise: amount - deposits - other,
    };
  });
}

/** Rows of one ledger account for transactions of the given types posted in the range. */
async function accountRows(
  r: Reader,
  account: "cash_clearing" | "provider_fees",
  where: SQL,
  sign: 1 | -1,
): Promise<{ id: string; postedOn: string; residentId: string | null; amountPaise: number }[]> {
  const rows = await rowsOf<{
    id: string;
    posted_on: string;
    resident_id: string | null;
    amount: string;
  }>(
    r.tx,
    sql`
      with ${ledgerCte(r.orgId)}
      select lt.id, lt.posted_on::text as posted_on, lt.resident_id,
             sum(e.amount_paise)::text as amount
        from lt
        join ledger_entries e on e.transaction_id = lt.id and e.org_id = ${r.orgId}
       where e.account = ${account} and ${where}
         and lt.posted_on between ${r.from}::date and ${r.to}::date
         and ${r.inScope(sql`lt.property_id`)}
       group by lt.id, lt.posted_on, lt.resident_id, lt.created_at
       order by lt.posted_on, lt.created_at, lt.id`,
  );
  return rows.map((row) => ({
    id: row.id,
    postedOn: row.posted_on,
    residentId: row.resident_id,
    amountPaise: sign * Number(row.amount),
  }));
}

/** Refunds paid in the range: the cash a `refund` transaction (or its reversal) took out. */
async function refundRows(r: Reader): Promise<RefundRow[]> {
  const rows = await accountRows(
    r,
    "cash_clearing",
    sql`(lt.type = 'refund' or exists (
           select 1 from ledger_transactions o
            where o.id = (select t.reverses_transaction_id from ledger_transactions t where t.id = lt.id)
              and o.type = 'refund'))`,
    -1,
  );
  return rows.map((row) => ({
    transactionId: row.id,
    postedOn: row.postedOn,
    residentId: row.residentId,
    amountPaise: row.amountPaise,
  }));
}

async function providerFeeRows(r: Reader): Promise<ProviderFeeRow[]> {
  const rows = await accountRows(r, "provider_fees", sql`true`, 1);
  return rows.map((row) => ({
    transactionId: row.id,
    postedOn: row.postedOn,
    amountPaise: row.amountPaise,
  }));
}

/** Each resident's receivable and deposit held at the end of `to` (rows that are both 0 left out). */
async function balanceRows(r: Reader): Promise<BalanceRow[]> {
  const rows = await rowsOf<{
    resident_id: string | null;
    resident_name: string | null;
    receivable: string;
    held: string;
  }>(
    r.tx,
    sql`
      with ${ledgerCte(r.orgId)}
      select lt.resident_id, res.full_name as resident_name,
             coalesce(sum(e.amount_paise) filter (where e.account = 'receivable'), 0)::text as receivable,
             (-coalesce(sum(e.amount_paise) filter (where e.account = 'deposit_liability'), 0))::text as held
        from lt
        join ledger_entries e on e.transaction_id = lt.id and e.org_id = ${r.orgId}
        left join residents res on res.id = lt.resident_id and res.org_id = ${r.orgId}
       where e.account in ('receivable', 'deposit_liability')
         and lt.posted_on <= ${r.to}::date
         and ${r.inScope(sql`lt.property_id`)}
       group by lt.resident_id, res.full_name
      having coalesce(sum(e.amount_paise) filter (where e.account = 'receivable'), 0) <> 0
          or coalesce(sum(e.amount_paise) filter (where e.account = 'deposit_liability'), 0) <> 0
       order by res.full_name, lt.resident_id`,
  );
  return rows.map((row) => ({
    residentId: row.resident_id,
    residentName: row.resident_name,
    receivablePaise: Number(row.receivable),
    depositHeldPaise: Number(row.held),
  }));
}

/** Non-void expenses with `spent_on` in the range, by category (every category, 0 included). */
async function expenseRows(r: Reader): Promise<ExpenseCategoryRow[]> {
  const rows = await rowsOf<{ category: string; paise: string }>(
    r.tx,
    sql`
      select e.category, sum(e.amount_paise)::text as paise
        from expenses e
       where e.org_id = ${r.orgId} and e.voided_at is null
         and e.spent_on between ${r.from}::date and ${r.to}::date
         and ${r.inScope(sql`e.property_id`)}
       group by e.category`,
  );
  const byCategory = new Map(rows.map((row) => [row.category, Number(row.paise)]));
  return EXPENSE_CATEGORY_VALUES.map((category) => ({
    category,
    paise: byCategory.get(category) ?? 0,
  }));
}

const READERS: { [K in FinanceRowKind]: (r: Reader) => Promise<FinanceRowsByKind[K]> } = {
  income: incomeRows,
  payments: paymentRows,
  refunds: refundRows,
  providerFees: providerFeeRows,
  balances: balanceRows,
  expenses: expenseRows,
};

const sum = <T>(rows: readonly T[], of: (row: T) => number) =>
  rows.reduce((total, row) => total + of(row), 0);

/** The report's figures inside an open transaction (the export job reads through this). */
export async function financeFigures(
  tx: Transaction,
  ctx: AuthzCtx,
  filters: FinanceFilters,
  now: Date,
): Promise<FinanceReport> {
  const inScope = await propertyCondition(tx, ctx, filters.propertyId);
  const r: Reader = { tx, orgId: ctx.orgId, from: filters.from, to: filters.to, inScope };
  const income = await incomeRows(r);
  const payments = await paymentRows(r);
  const refunds = await refundRows(r);
  const fees = await providerFeeRows(r);
  const balances = await balanceRows(r);
  const expenses = await expenseRows(r);

  const rentPaise = sum(income, (row) => row.rentPaise);
  const feesPaise = sum(income, (row) => row.feesPaise);
  const deductionsPaise = sum(income, (row) => row.deductionsPaise);
  const incomePaise = rentPaise + feesPaise + deductionsPaise;
  const operatingPaise = sum(expenses, (row) => row.paise);
  const providerFeesPaise = sum(fees, (row) => row.amountPaise);
  const totalExpensesPaise = operatingPaise + providerFeesPaise;
  const rentAndFeesPaise = sum(payments, (row) => row.rentAndFeesPaise);
  const depositsPaise = sum(payments, (row) => row.depositsPaise);
  const advanceCreditPaise = sum(payments, (row) => row.advanceCreditPaise);

  return {
    from: filters.from,
    to: filters.to,
    asOf: now.toISOString(),
    accrual: {
      rentPaise,
      feesPaise,
      deductionsPaise,
      incomePaise,
      netPaise: incomePaise - totalExpensesPaise,
    },
    cash: {
      rentAndFeesPaise,
      depositsPaise,
      advanceCreditPaise,
      receivedPaise: rentAndFeesPaise + depositsPaise + advanceCreditPaise,
      refundsPaise: sum(refunds, (row) => row.amountPaise),
      netPaise: rentAndFeesPaise - totalExpensesPaise,
    },
    dues: { receivablePaise: sum(balances, (row) => row.receivablePaise) },
    deposits: {
      collectedPaise: depositsPaise,
      heldPaise: sum(balances, (row) => row.depositHeldPaise),
    },
    expenses: {
      byCategory: expenses,
      operatingPaise,
      providerFeesPaise,
      totalPaise: totalExpensesPaise,
    },
  };
}

/**
 * `financeReport` (`report.finance`, AC21 to AC23): the figures for a range and a property
 * filter. Errors: `FORBIDDEN`, `NOT_FOUND` (a property outside the scope or of another
 * organisation), `VALIDATION_FAILED` (dates). Works in a read-only organisation.
 */
export async function financeReport(
  ctx: AuthzCtx,
  rawInput: unknown,
  deps: ReportsDeps = {},
): Promise<FinanceReport> {
  authorize(ctx, "report.finance");
  const filters = parseFinanceFilters(rawInput);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    (tx) => financeFigures(tx, ctx, filters, now),
    deps.database ?? db(),
    snapshot,
  );
}

/** `financeRows` (`report.finance`): the rows one group of figures sums, for the same filters. */
export async function financeRows<K extends FinanceRowKind>(
  ctx: AuthzCtx,
  kind: K,
  rawInput: unknown,
  deps: ReportsDeps = {},
): Promise<FinanceRowsByKind[K]> {
  authorize(ctx, "report.finance");
  const filters = parseFinanceFilters(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const inScope = await propertyCondition(tx, ctx, filters.propertyId);
      return READERS[kind]({ tx, orgId: ctx.orgId, from: filters.from, to: filters.to, inScope });
    },
    deps.database ?? db(),
    snapshot,
  );
}

/** One figure of the report as the page and the export show it. */
export interface FinanceLine {
  section: string;
  line: string;
  paise: number;
}

const CATEGORY_LABELS: Record<(typeof EXPENSE_CATEGORY_VALUES)[number], string> = {
  utilities: "Utilities",
  repairs: "Repairs",
  salaries: "Salaries",
  food: "Food",
  supplies: "Supplies",
  rent_and_lease: "Rent and lease",
  internet_and_phone: "Internet and phone",
  other: "Other",
};

/**
 * The report as rows (section, line, amount): what `/reports/finance` shows and what the export
 * holds, from one function so they agree (AC24). Deposits are their own section, never income.
 */
export function financeLines(report: FinanceReport): FinanceLine[] {
  const { accrual, cash, dues, deposits, expenses } = report;
  return [
    { section: "Income billed", line: "Rent", paise: accrual.rentPaise },
    { section: "Income billed", line: "Fees and extras", paise: accrual.feesPaise },
    { section: "Income billed", line: "Deductions kept", paise: accrual.deductionsPaise },
    { section: "Income billed", line: "Total income billed", paise: accrual.incomePaise },
    { section: "Money received", line: "Rent and fees", paise: cash.rentAndFeesPaise },
    { section: "Money received", line: "Deposits", paise: cash.depositsPaise },
    { section: "Money received", line: "Advance credit", paise: cash.advanceCreditPaise },
    { section: "Money received", line: "Total received", paise: cash.receivedPaise },
    { section: "Money received", line: "Refunds paid", paise: cash.refundsPaise },
    ...expenses.byCategory.map((row) => ({
      section: "Expenses",
      line: CATEGORY_LABELS[row.category],
      paise: row.paise,
    })),
    { section: "Expenses", line: "Payment provider fees", paise: expenses.providerFeesPaise },
    { section: "Expenses", line: "Total expenses", paise: expenses.totalPaise },
    { section: "Net", line: "Income billed minus expenses", paise: accrual.netPaise },
    { section: "Net", line: "Rent and fees received minus expenses", paise: cash.netPaise },
    { section: "Dues", line: "Dues at the end of the range", paise: dues.receivablePaise },
    { section: "Deposits", line: "Deposits collected", paise: deposits.collectedPaise },
    {
      section: "Deposits",
      line: "Deposit held at the end of the range",
      paise: deposits.heldPaise,
    },
  ];
}
