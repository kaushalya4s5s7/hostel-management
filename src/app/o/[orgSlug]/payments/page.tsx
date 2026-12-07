import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  PROOF_STATUS_LABELS,
} from "@/lib/payments/labels";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { listBillingProperties } from "@/server/billing";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listPayments, paymentsSummary, reconciliationCounts } from "@/server/payments";
import { orNotFound } from "../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/payments">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Payments" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const FIELD_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";

type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const FILTER_KEYS = ["property", "method", "status", "from", "to", "resident"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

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

/**
 * Payments (F8, `ledger.view`): the month's tiles and the payment list with filters in the URL,
 * 20 to a page, newest first. Plain GET links, so it works without JavaScript. Wardens and
 * maintenance get the 403 page.
 */
export default async function PaymentsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/payments">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const properties = await orNotFound(listBillingProperties(ctx));
  const pageNumber = Number(text(query.page));
  const [summary, counts, list] = await Promise.all([
    orNotFound(paymentsSummary(ctx)),
    orNotFound(reconciliationCounts(ctx)),
    orNotFound(
      listPayments(ctx, {
        propertyId: properties.find((p) => p.id === text(query.property))?.id,
        method: Object.hasOwn(PAYMENT_METHOD_LABELS, text(query.method))
          ? (text(query.method) as "cash")
          : undefined,
        status: Object.hasOwn(PAYMENT_STATUS_LABELS, text(query.status))
          ? (text(query.status) as "pending")
          : undefined,
        from: DATE.test(text(query.from)) ? text(query.from) : undefined,
        to: DATE.test(text(query.to)) ? text(query.to) : undefined,
        resident: text(query.resident) || undefined,
        page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
      }),
    ),
  ]);
  const base = `/o/${ctx.orgSlug}/payments`;
  const filtered = FILTER_KEYS.some((key) => text(query[key]));
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div className="flex max-w-6xl flex-col gap-10">
      <PageHeader
        title="Payments"
        subtitle={`Money received by ${ctx.orgName}.`}
        actions={
          roleAllows(ctx.role, "payment.record") ? (
            <Link href={`${base}/new`} className={buttonVariants({ variant: "default" })}>
              Record payment
            </Link>
          ) : null
        }
      />

      <section aria-label="This month" className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Received this month" value={formatPaise(summary.receivedThisMonthPaise)} />
        <StatTile label="Online payments pending" value={summary.onlinePending} />
        <Link href={`${base}/reconciliation`} className="rounded-panel focus-visible:outline-2">
          <StatTile
            label="Items to reconcile"
            value={Object.values(counts).reduce((sum, n) => sum + n, 0)}
            hint="Open the reconciliation page"
          />
        </Link>
      </section>

      <section aria-labelledby="list">
        <h2 id="list" className="font-heading text-xl font-semibold">
          All payments
        </h2>
        <form method="get" className="mt-4 grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="property">Property</Label>
            <select
              id="property"
              name="property"
              defaultValue={text(query.property)}
              className={FIELD_CLASS}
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
            <Label htmlFor="method">Method</Label>
            <select
              id="method"
              name="method"
              defaultValue={text(query.method)}
              className={FIELD_CLASS}
            >
              <option value="">Any</option>
              {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => (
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
              className={FIELD_CLASS}
            >
              <option value="">Any</option>
              {Object.entries(PAYMENT_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="from">From</Label>
            <input
              id="from"
              name="from"
              type="date"
              defaultValue={text(query.from)}
              className={FIELD_CLASS}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="to">To</Label>
            <input
              id="to"
              name="to"
              type="date"
              defaultValue={text(query.to)}
              className={FIELD_CLASS}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="resident">Resident</Label>
            <input
              id="resident"
              name="resident"
              type="search"
              defaultValue={text(query.resident)}
              className={FIELD_CLASS}
            />
          </div>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply
          </button>
        </form>

        {list.payments.length === 0 ? (
          <EmptyState title={filtered ? "No payments match" : "No payments yet"} className="mt-6">
            {filtered
              ? "Try different filters or clear them."
              : "Record a payment when a resident pays, or wait for an online payment."}
          </EmptyState>
        ) : (
          <div className={`${tableClasses.panel} mt-6`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Receipt", "Resident", "Property", "Method", "Date", "Status"].map(
                    (heading) => (
                      <th key={heading} scope="col" className={tableClasses.th}>
                        {heading}
                      </th>
                    ),
                  )}
                  <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.payments.map((payment) => (
                  <tr key={payment.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link href={`${base}/${payment.id}`} className={LINK_CLASS}>
                        {payment.receiptNumber ?? "No receipt yet"}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>{payment.residentName}</td>
                    <td className={tableClasses.cell}>{payment.propertyName}</td>
                    <td className={tableClasses.cell}>{PAYMENT_METHOD_LABELS[payment.method]}</td>
                    <td className={tableClasses.cell}>
                      {formatDay(
                        payment.receivedOn ?? payment.createdAt.toISOString().slice(0, 10),
                      )}
                    </td>
                    <td className={tableClasses.cell}>
                      <Badge variant={payment.status === "failed" ? "outline" : "secondary"}>
                        {payment.proofStatus === "pending"
                          ? PROOF_STATUS_LABELS.pending
                          : PAYMENT_STATUS_LABELS[payment.status]}
                      </Badge>
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {formatPaise(payment.amountPaise)}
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
              Page {list.page} of {lastPage} · {list.total} payments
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
