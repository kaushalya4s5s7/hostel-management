import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { ReceiptText } from "lucide-react";
import { AsOf } from "@/components/reports/as-of";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { LINK_CLASS, Pager } from "@/components/reports/pager";
import { PropertySelect, SELECT_CLASS } from "@/components/reports/property-select";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { formatPaise } from "@/lib/money";
import { hrefWith, intParam, pageParam, propertyParam, text } from "@/lib/reports/params";
import { formatDay } from "@/lib/stays";
import { ExportButton } from "@/components/reports/export-button";
import { requestExportAction } from "../actions";
import { getPageCtx } from "@/server/identity";
import {
  holdsAll,
  listOverdue,
  listReportProperties,
  METRIC_PERMISSIONS,
  mayExport,
} from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, METRIC_PERMISSIONS.overdue)) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/overdue">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Overdue dues" };
}

/** Overdue dues (F16.1): invoices past their due date with an amount due; the total is the tile's number. */
export default async function OverdueReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/overdue">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const checked = intParam(
    text(query.minDays),
    0,
    365,
    "Days overdue must be from 0 to 365, so the filter was not applied.",
  );
  const minDays = checked.value;
  const [properties, list] = await Promise.all([
    orNotFound(listReportProperties(ctx)),
    orNotFound(listOverdue(ctx, { propertyId, minDays, page: pageParam(query) })),
  ]);
  const base = `/o/${ctx.orgSlug}/reports/overdue`;

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Overdue dues"
        subtitle="Invoices past their due date that still have an amount due. Most overdue first."
        actions={
          <Link href={`/o/${ctx.orgSlug}`} className={buttonVariants({ variant: "outline" })}>
            Back to Overview
          </Link>
        }
      />
      <form
        method="get"
        className="grid gap-4 sm:grid-cols-[minmax(0,20rem)_12rem_auto] sm:items-end"
      >
        <PropertySelect properties={properties} value={propertyId ?? ""} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="minDays">At least this many days overdue</Label>
          <input
            id="minDays"
            name="minDays"
            type="number"
            min={0}
            max={365}
            defaultValue={minDays ?? ""}
            className={SELECT_CLASS}
          />
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>
      {mayExport(ctx, "overdue") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="overdue"
          filters={{ propertyId, minDays }}
          request={requestExportAction}
        />
      ) : null}
      {checked.notice ? (
        <p role="alert" className="text-sm text-destructive">
          {checked.notice}
        </p>
      ) : null}
      <AsOf iso={list.asOf} />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {list.total} overdue {list.total === 1 ? "invoice" : "invoices"}
      </p>
      {list.rows.length === 0 ? (
        <EmptyState icon={<ReceiptText />} title="Nothing overdue">
          No invoice is past its due date with an amount still due.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Overdue invoices</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Invoice", "Resident", "Property", "Due date"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Days overdue
                </th>
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Amount due
                </th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.invoiceId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <Link
                      href={`/o/${ctx.orgSlug}/billing/invoices/${row.invoiceId}`}
                      className={LINK_CLASS}
                    >
                      {row.number}
                    </Link>
                  </td>
                  <td className={tableClasses.cell}>{row.residentName}</td>
                  <td className={tableClasses.cell}>{row.propertyName}</td>
                  <td className={tableClasses.cell}>{formatDay(row.dueDate)}</td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {row.daysOverdue}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {formatPaise(row.amountDuePaise)}
                  </td>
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
        noun="invoices"
        hrefFor={(page) => hrefWith(base, { property: propertyId, minDays, page })}
      />
    </div>
  );
}
