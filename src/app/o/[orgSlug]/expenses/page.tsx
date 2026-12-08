import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { Wallet } from "lucide-react";
import { DateRangeFields } from "@/components/reports/date-range-fields";
import { ExpenseRowActions } from "@/components/expenses/expense-row-actions";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { LINK_CLASS, Pager } from "@/components/reports/pager";
import { SELECT_CLASS } from "@/components/reports/property-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { UnusableFilters } from "@/components/unusable-filters";
import { unusableFilters, unusablePage } from "@/lib/list-filters";
import { formatPaise } from "@/lib/money";
import { dateRangeParam, hrefWith, pageParam, propertyParam, text } from "@/lib/reports/params";
import { formatDay } from "@/lib/stays";
import {
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_CATEGORY_VALUES,
  EXPENSE_MODE_LABELS,
  EXPENSE_MODE_VALUES,
  listExpenses,
  receiptLimits,
  VOIDED_FILTERS,
} from "@/server/expenses";
import { ExportButton } from "@/components/reports/export-button";
import { requestExportAction } from "../reports/actions";
import { getPageCtx } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { holdsAll, mayExport } from "@/server/reports";
import { orNotFound } from "../properties/page-guard";
import {
  confirmExpenseReceiptUploadAction,
  requestExpenseReceiptUploadAction,
  voidExpenseAction,
} from "./actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, ["report.finance"])) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/expenses">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Expenses" };
}

const VOIDED_LABELS: Record<string, string> = {
  exclude: "Hide void",
  include: "Show void",
  only: "Only void",
};
const FILTER_KEYS = ["property", "category", "mode", "from", "to", "voided"] as const;

/**
 * Expenses (F11.1, `report.finance`): what the organisation spent, with filters in the URL and a
 * total of the filtered rows that are not void. Owners and accountants can record, add a receipt
 * and void; a void expense stays visible when asked for and never counts in the total. Plain GET
 * filters, so it works without JavaScript.
 */
export default async function ExpensesPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/expenses">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const category = EXPENSE_CATEGORY_VALUES.find((value) => value === text(query.category));
  const mode = EXPENSE_MODE_VALUES.find((value) => value === text(query.mode));
  const range = dateRangeParam(text(query.from), text(query.to));
  const { from, to } = range;
  const voided = VOIDED_FILTERS.find((value) => value === text(query.voided));
  const [{ properties }, list] = await Promise.all([
    orNotFound(listProperties(ctx)),
    orNotFound(
      listExpenses(ctx, { propertyId, category, mode, from, to, voided, page: pageParam(query) }),
    ),
  ]);
  const base = `/o/${ctx.orgSlug}/expenses`;
  const canManage = holdsAll(ctx, ["expense.manage"]) && !ctx.support;
  const { maxBytes } = receiptLimits();
  const filtered = FILTER_KEYS.some((key) => text(query[key]));
  const values = { property: propertyId, category, mode, from, to, voided };
  const unusable = [
    ...unusableFilters([
      { label: "Property", value: text(query.property), allowed: propertyId ? [propertyId] : [] },
      { label: "Category", value: text(query.category), allowed: EXPENSE_CATEGORY_VALUES },
      { label: "Paid by", value: text(query.mode), allowed: EXPENSE_MODE_VALUES },
      { label: "Void expenses", value: text(query.voided), allowed: VOIDED_FILTERS },
    ]),
    ...(unusablePage(text(query.page)) ? ["Page"] : []),
  ];

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Expenses"
        subtitle={`What ${ctx.orgName} spent, by property.`}
        actions={
          canManage ? (
            <Link href={`${base}/new`} className={buttonVariants()}>
              Record expense
            </Link>
          ) : null
        }
      />
      <UnusableFilters labels={unusable} href={base} linkLabel="Show all expenses" />
      <form
        method="get"
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(6,1fr)_auto] lg:items-end"
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="property">Property</Label>
          <select
            id="property"
            name="property"
            defaultValue={propertyId ?? ""}
            className={SELECT_CLASS}
          >
            <option value="">All properties</option>
            {properties.map((property) => (
              <option key={property.id} value={property.id}>
                {property.name} ({property.code})
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="category">Category</Label>
          <select
            id="category"
            name="category"
            defaultValue={category ?? ""}
            className={SELECT_CLASS}
          >
            <option value="">Any</option>
            {EXPENSE_CATEGORY_VALUES.map((value) => (
              <option key={value} value={value}>
                {EXPENSE_CATEGORY_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="mode">Paid by</Label>
          <select id="mode" name="mode" defaultValue={mode ?? ""} className={SELECT_CLASS}>
            <option value="">Any</option>
            {EXPENSE_MODE_VALUES.map((value) => (
              <option key={value} value={value}>
                {EXPENSE_MODE_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <DateRangeFields from={from ?? ""} to={to ?? ""} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="voided">Void expenses</Label>
          <select
            id="voided"
            name="voided"
            defaultValue={voided ?? "exclude"}
            className={SELECT_CLASS}
          >
            {VOIDED_FILTERS.map((value) => (
              <option key={value} value={value}>
                {VOIDED_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>

      {mayExport(ctx, "expenses") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="expenses"
          filters={{ propertyId, category, mode, from, to, voided }}
          request={requestExportAction}
        />
      ) : null}
      {range.notice ? (
        <p role="alert" className="text-sm text-destructive">
          {range.notice}
        </p>
      ) : null}
      <section aria-label="Total" className="grid gap-4 sm:grid-cols-2">
        <StatTile
          label="Total spent"
          value={formatPaise(list.nonVoid.paise)}
          hint="Void expenses are not counted"
        />
        <StatTile label="Expenses counted" value={list.nonVoid.count} />
      </section>

      {list.rows.length === 0 ? (
        <EmptyState
          icon={<Wallet />}
          title={filtered ? "No expenses match" : "No expenses yet"}
          action={
            canManage && !filtered ? (
              <Link href={`${base}/new`} className={buttonVariants()}>
                Record expense
              </Link>
            ) : null
          }
        >
          {filtered
            ? "Try different filters or clear them."
            : "Record what you spend on each property, with the receipt, to see what it costs to run."}
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Expenses</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Date", "Property", "Category", "Vendor", "Paid by"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Amount
                </th>
                <th scope="col" className={tableClasses.th}>
                  Receipt
                </th>
                {canManage ? (
                  <th scope="col" className={tableClasses.th}>
                    Actions
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.id} className={tableClasses.row}>
                  <td className={tableClasses.cell}>{formatDay(row.spentOn)}</td>
                  <td className={tableClasses.cell}>{row.propertyName}</td>
                  <td className={tableClasses.cell}>{EXPENSE_CATEGORY_LABELS[row.category]}</td>
                  <td className={tableClasses.cell}>
                    {row.vendor}
                    {row.voided ? (
                      <span className="mt-1 block">
                        <Badge variant="outline">Void</Badge>
                        {row.voidReason ? (
                          <span className="ml-2 text-[13px] text-muted-foreground">
                            {row.voidReason}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </td>
                  <td className={tableClasses.cell}>{EXPENSE_MODE_LABELS[row.mode]}</td>
                  <td
                    className={`${tableClasses.cell} ${tableClasses.numeric} ${row.voided ? "line-through" : ""}`}
                  >
                    {formatPaise(row.amountPaise)}
                  </td>
                  <td className={tableClasses.cell}>
                    {row.receiptDocumentId ? (
                      <a
                        href={`/api/expense-receipts/${row.receiptDocumentId}?org=${encodeURIComponent(ctx.orgSlug)}`}
                        className={LINK_CLASS}
                      >
                        Open<span className="sr-only"> receipt for {row.vendor}</span>
                      </a>
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </td>
                  {canManage ? (
                    <td className={tableClasses.cell}>
                      {row.voided ? null : (
                        <ExpenseRowActions
                          orgSlug={ctx.orgSlug}
                          expenseId={row.id}
                          label={`${row.vendor}, ${formatDay(row.spentOn)}`}
                          canAddReceipt={row.receiptDocumentId === null}
                          maxBytes={maxBytes}
                          receipt={{
                            request: requestExpenseReceiptUploadAction,
                            confirm: confirmExpenseReceiptUploadAction,
                          }}
                          voidExpense={voidExpenseAction}
                        />
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        page={list.page}
        pageSize={list.pageSize}
        total={list.total}
        noun="expenses"
        hrefFor={(page) => hrefWith(base, { ...values, page })}
      />
    </div>
  );
}
