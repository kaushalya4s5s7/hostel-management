import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { AsOf } from "@/components/reports/as-of";
import { ExportButton } from "@/components/reports/export-button";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { PropertySelect, SELECT_CLASS } from "@/components/reports/property-select";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { propertyDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { propertyParam, text } from "@/lib/reports/params";
import { formatDay } from "@/lib/stays";
import { AppError } from "@/server/errors";
import { getPageCtx } from "@/server/identity";
import {
  FINANCE_MAX_DAYS,
  financeLines,
  financeReport,
  holdsAll,
  listReportProperties,
  mayExport,
  type FinanceLine,
  type FinanceReport,
} from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";
import { requestExportAction } from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, ["report.finance"])) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/finance">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Finance report" };
}

/** What each section means, in one line under its heading. */
const SECTIONS: readonly { name: string; detail: string }[] = [
  {
    name: "Income billed",
    detail:
      "What was invoiced or kept in the range, on the day it was posted. Deposits and balances carried over from an old system are not income.",
  },
  {
    name: "Money received",
    detail:
      "Payments by the day they were received, split by what they paid for. A reversed payment is taken off on the day it was reversed.",
  },
  {
    name: "Expenses",
    detail: "Expenses by the day the money was spent. Void expenses are left out.",
  },
  { name: "Net", detail: "Income minus expenses, both ways of counting income." },
  { name: "Dues", detail: "What residents owe at the end of the last day of the range." },
  {
    name: "Deposits",
    detail: "Security deposits are money held for residents, shown apart from income.",
  },
];

const TOTAL_LINES = new Set(["Total income billed", "Total received", "Total expenses"]);

/** The range the page opens with: the first of this month to today. */
function defaultRange(): Range {
  const today = propertyDate(new Date());
  return { from: `${today.slice(0, 8)}01`, to: today };
}

type Range = { from: string; to: string };

/** Reads the report for the asked range; dates the service refuses fall back to this month. */
async function load(
  ctx: Awaited<ReturnType<typeof sectionCtx>>,
  asked: Range,
  fallback: Range,
  propertyId: string | undefined,
): Promise<{ report: FinanceReport; range: Range; notice: string | null }> {
  const read = (dates: Range) =>
    orNotFound(financeReport(ctx, { ...dates, ...(propertyId ? { propertyId } : {}) }));
  try {
    return { report: await read(asked), range: asked, notice: null };
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "VALIDATION_FAILED") throw error;
    return {
      report: await read(fallback),
      range: fallback,
      notice: `Enter a first and a last date, at most ${FINANCE_MAX_DAYS} days apart. This month is shown instead.`,
    };
  }
}

/**
 * Finance report (F11, `report.finance`): income billed and money received for a date range and
 * a property, with dues, deposits and expenses. The figures are the export's rows.
 */
export default async function FinanceReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/finance">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const fallback = defaultRange();
  const asked = { from: text(query.from) || fallback.from, to: text(query.to) || fallback.to };

  const { report, range, notice } = await load(ctx, asked, fallback, propertyId);
  const properties = await orNotFound(listReportProperties(ctx));
  const lines = financeLines(report);
  const bySection = new Map<string, FinanceLine[]>();
  for (const line of lines) {
    bySection.set(line.section, [...(bySection.get(line.section) ?? []), line]);
  }

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title="Finance report"
        subtitle={`${formatDay(range.from)} to ${formatDay(range.to)}. Income as it was billed and money as it came in, with dues, deposits and expenses.`}
        actions={
          <Link
            href={`/o/${ctx.orgSlug}/reports`}
            className={buttonVariants({ variant: "outline" })}
          >
            Back to Reports
          </Link>
        }
      />
      <form
        method="get"
        className="grid gap-4 sm:grid-cols-[minmax(0,16rem)_10rem_10rem_auto] sm:items-end"
      >
        <PropertySelect properties={properties} value={propertyId ?? ""} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="from">First date</Label>
          <input
            id="from"
            name="from"
            type="date"
            required
            defaultValue={range.from}
            className={SELECT_CLASS}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="to">Last date</Label>
          <input
            id="to"
            name="to"
            type="date"
            required
            defaultValue={range.to}
            className={SELECT_CLASS}
          />
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>
      {mayExport(ctx, "finance") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="finance"
          filters={{ propertyId, from: range.from, to: range.to }}
          request={requestExportAction}
        />
      ) : null}
      {notice ? (
        <p role="alert" className="text-sm text-destructive">
          {notice}
        </p>
      ) : null}
      <AsOf iso={report.asOf} />
      <div className="grid gap-5 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <section
            key={section.name}
            aria-labelledby={`finance-${section.name}`}
            className={tableClasses.panel}
          >
            <div className="flex flex-col gap-1 border-b border-border p-4">
              <h2 id={`finance-${section.name}`} className="font-heading text-lg font-semibold">
                {section.name}
              </h2>
              <p className="text-sm text-muted-foreground">{section.detail}</p>
            </div>
            <table className={tableClasses.table}>
              <caption className="sr-only">{section.name}</caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {(bySection.get(section.name) ?? []).map((line) => (
                  <tr key={line.line} className={tableClasses.row}>
                    <th
                      scope="row"
                      className={`${tableClasses.cell} text-left ${TOTAL_LINES.has(line.line) ? "font-semibold" : "font-normal"}`}
                    >
                      {line.line}
                    </th>
                    <td
                      className={`${tableClasses.cell} text-right tabular-nums ${TOTAL_LINES.has(line.line) ? "font-semibold" : ""}`}
                    >
                      {formatPaise(line.paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </div>
  );
}
