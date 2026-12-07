import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { StartRun } from "@/components/billing/start-run";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { invalidInvoiceFilters } from "@/lib/invoice-filters";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { addMonths } from "@/lib/billing/dates";
import {
  INVOICE_KIND_LABELS,
  INVOICE_STATUS_LABELS,
  RUN_STATUS_LABELS,
} from "@/lib/billing/labels";
import { nextBillingDay, periodContaining } from "@/lib/billing/periods";
import { propertyDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { systemClock } from "@/server/adapters/clock";
import {
  billingSummary,
  listBillingProperties,
  listInvoices,
  listLatestRuns,
} from "@/server/billing";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../properties/page-guard";
import { previewCycleRunAction, startCycleRunAction } from "./actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Billing" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";
const INPUT_CLASS = SELECT_CLASS;

type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const FILTER_KEYS = ["property", "period", "kind", "status", "resident"];

function pageHref(base: string, params: SearchParams, page: number): string {
  const next = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = text(params[key]);
    if (value) next.set(key, value);
  }
  if (page > 1) next.set("page", String(page));
  const query = next.toString();
  return query ? `${base}?${query}` : base;
}

/** The billing-day dates a run can start: this period and the five before it, plus the next. */
function runPeriods(billingDay: number, today: string): { periods: string[]; current: string } {
  const current = periodContaining(today, {
    cycle: "monthly",
    billingDay,
    cycleStartMonth: 1,
  }).start;
  const next = nextBillingDay(today, billingDay);
  const periods = [next, current, ...[1, 2, 3, 4, 5].map((n) => addMonths(current, -n))];
  return { periods, current };
}

/**
 * Billing (F7, `ledger.view`): the month's tiles, each property's latest run with "Start run",
 * and the invoice list with filters in the URL, 20 to a page. Plain GET links, so it works
 * without JavaScript. Wardens and maintenance get the 403 page.
 */
export default async function BillingPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/billing">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const properties = await orNotFound(listBillingProperties(ctx));
  const pageNumber = Number(text(query.page));
  const [summary, runs, list] = await Promise.all([
    orNotFound(billingSummary(ctx)),
    orNotFound(listLatestRuns(ctx)),
    orNotFound(
      listInvoices(ctx, {
        propertyId: properties.find((p) => p.id === text(query.property))?.id,
        periodStart: /^\d{4}-\d{2}-\d{2}$/.test(text(query.period))
          ? text(query.period)
          : undefined,
        kind: ["cycle", "adhoc", "deposit", "adjustment", "opening_balance"].includes(
          text(query.kind),
        )
          ? (text(query.kind) as "cycle")
          : undefined,
        status: ["issued", "partially_paid", "paid", "void"].includes(text(query.status))
          ? (text(query.status) as "issued")
          : undefined,
        resident: text(query.resident) || undefined,
        page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
      }),
    ),
  ]);
  const base = `/o/${ctx.orgSlug}/billing`;
  const canRun = roleAllows(ctx.role, "billing.run");
  const runOf = new Map(runs.map((run) => [run.propertyId, run]));
  const activeProperties = properties.filter((p) => p.status === "active");
  const filtered = FILTER_KEYS.some((key) => text(query[key]));
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));
  const unusable = invalidInvoiceFilters(
    {
      property: text(query.property),
      period: text(query.period),
      kind: text(query.kind),
      status: text(query.status),
      page: text(query.page),
    },
    properties.map((p) => p.id),
  );

  return (
    <div className="flex max-w-6xl flex-col gap-10">
      <PageHeader
        title="Billing"
        subtitle={`Rent runs and invoices of ${ctx.orgName}.`}
        actions={
          <>
            {roleAllows(ctx.role, "billing.invoice") ? (
              <Link
                href={`${base}/invoices/new`}
                className={buttonVariants({ variant: "outline" })}
              >
                New invoice
              </Link>
            ) : null}
            <Link href={`${base}/reminders`} className={buttonVariants({ variant: "outline" })}>
              Reminder emails
            </Link>
            {roleAllows(ctx.role, "billing.adjust") ? (
              <Link href={`${base}/approvals`} className={buttonVariants({ variant: "outline" })}>
                Approvals
              </Link>
            ) : null}
            {roleAllows(ctx.role, "billing.configure") ? (
              <Link href={`${base}/settings`} className={buttonVariants({ variant: "outline" })}>
                Settings
              </Link>
            ) : null}
          </>
        }
      />

      <section aria-label="This month" className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Invoiced this month" value={formatPaise(summary.invoicedThisMonthPaise)} />
        <StatTile label="Invoices issued" value={summary.invoicesIssuedThisMonth} />
        <StatTile label="Corrections pending" value={summary.correctionsPending} />
      </section>

      <section aria-labelledby="runs">
        <h2 id="runs" className="font-heading text-xl font-semibold">
          Runs
        </h2>
        {activeProperties.length === 0 ? (
          <EmptyState title="No properties to bill" className="mt-4">
            Add a property and check residents in, then start a run here.
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-4`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Property", "Latest run", "Progress", ""].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeProperties.map((property) => {
                  const run = runOf.get(property.id);
                  const today = propertyDate(systemClock.now(), property.timezone);
                  const { periods, current } = runPeriods(property.billingDay, today);
                  return (
                    <tr key={property.id} className={tableClasses.row}>
                      <td className={tableClasses.cell}>{property.name}</td>
                      <td className={tableClasses.cell}>
                        {run ? (
                          <Link href={`${base}/runs/${run.id}`} className={LINK_CLASS}>
                            {formatDay(run.periodStart)}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">No run yet</span>
                        )}
                      </td>
                      <td className={tableClasses.cell}>
                        {run ? (
                          <>
                            <Badge variant={run.status === "failed" ? "destructive" : "secondary"}>
                              {RUN_STATUS_LABELS[run.status]}
                            </Badge>{" "}
                            <span className="text-muted-foreground">
                              {run.invoicesIssued} invoices · {formatPaise(run.totalPaise)}
                            </span>
                          </>
                        ) : null}
                      </td>
                      <td className={`${tableClasses.cell} text-right`}>
                        {canRun ? (
                          <StartRun
                            orgSlug={ctx.orgSlug}
                            propertyId={property.id}
                            propertyName={property.name}
                            periods={periods}
                            defaultPeriod={current}
                            preview={previewCycleRunAction}
                            start={startCycleRunAction}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="invoices">
        <h2 id="invoices" className="font-heading text-xl font-semibold">
          Invoices
        </h2>
        {unusable.length > 0 ? (
          <div
            role="alert"
            className="mt-3 max-w-3xl rounded-panel border border-destructive/40 bg-destructive/10 p-4 text-sm"
          >
            <p className="font-semibold">These filters can&apos;t be used</p>
            <p className="mt-1">
              {unusable.join(", ")}: not a value from the list, so the list below ignores{" "}
              {unusable.length === 1 ? "it" : "them"}.
            </p>
            <Link href={base} className={`${LINK_CLASS} mt-2`}>
              Show all invoices
            </Link>
          </div>
        ) : null}
        <form
          method="get"
          className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(5,1fr)_auto] lg:items-end"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="property">Property</Label>
            <select
              id="property"
              name="property"
              defaultValue={text(query.property)}
              className={SELECT_CLASS}
            >
              <option value="">All properties</option>
              {properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="period">Period starting</Label>
            <input
              id="period"
              name="period"
              type="date"
              defaultValue={text(query.period)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="kind">Kind</Label>
            <select id="kind" name="kind" defaultValue={text(query.kind)} className={SELECT_CLASS}>
              <option value="">Any</option>
              {Object.entries(INVOICE_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="status">Status</Label>
            <select
              id="status"
              name="status"
              defaultValue={text(query.status)}
              className={SELECT_CLASS}
            >
              <option value="">Any</option>
              {Object.entries(INVOICE_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="resident">Resident</Label>
            <input
              id="resident"
              name="resident"
              type="search"
              defaultValue={text(query.resident)}
              className={INPUT_CLASS}
            />
          </div>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply
          </button>
        </form>

        {list.invoices.length === 0 ? (
          <EmptyState title={filtered ? "No invoices match" : "No invoices yet"} className="mt-6">
            {filtered
              ? "Try different filters or clear them."
              : "Start a run for a property above: every checked-in resident gets an invoice."}
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-6`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Number", "Resident", "Property", "Kind", "Period", "Due", "Status"].map(
                    (heading) => (
                      <th key={heading} scope="col" className={tableClasses.th}>
                        {heading}
                      </th>
                    ),
                  )}
                  <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                    Total
                  </th>
                  <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                    Amount due
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.invoices.map((invoice) => (
                  <tr key={invoice.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link href={`${base}/invoices/${invoice.id}`} className={LINK_CLASS}>
                        {invoice.number}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>{invoice.residentName}</td>
                    <td className={tableClasses.cell}>{invoice.propertyName}</td>
                    <td className={tableClasses.cell}>
                      {INVOICE_KIND_LABELS[invoice.kind]}
                      {invoice.adjustsNumber ? (
                        <span className="block text-muted-foreground">
                          of {invoice.adjustsNumber}
                        </span>
                      ) : null}
                    </td>
                    <td className={tableClasses.cell}>
                      {invoice.periodStart ? formatDay(invoice.periodStart) : "—"}
                    </td>
                    <td className={tableClasses.cell}>{formatDay(invoice.dueDate)}</td>
                    <td className={tableClasses.cell}>
                      <Badge variant={invoice.status === "void" ? "outline" : "secondary"}>
                        {INVOICE_STATUS_LABELS[invoice.status]}
                      </Badge>
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {formatPaise(invoice.totalPaise)}
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {invoice.status === "void" || invoice.kind === "adjustment"
                        ? "—"
                        : formatPaise(invoice.amountDuePaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {lastPage > 1 ? (
          <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
            {list.page > 1 ? (
              <Link href={pageHref(base, query, list.page - 1)} className={LINK_CLASS}>
                Previous
              </Link>
            ) : null}
            <span className="text-muted-foreground">
              Page {list.page} of {lastPage} · {list.total} invoices
            </span>
            {list.page < lastPage ? (
              <Link href={pageHref(base, query, list.page + 1)} className={LINK_CLASS}>
                Next
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
