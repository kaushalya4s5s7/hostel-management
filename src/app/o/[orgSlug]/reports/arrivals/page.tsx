import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { CalendarClock } from "lucide-react";
import { AsOf } from "@/components/reports/as-of";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { LINK_CLASS, Pager } from "@/components/reports/pager";
import { PropertySelect, SELECT_CLASS } from "@/components/reports/property-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { hrefWith, intParam, pageParam, propertyParam, text } from "@/lib/reports/params";
import { formatDay } from "@/lib/stays";
import { ExportButton } from "@/components/reports/export-button";
import { requestExportAction } from "../actions";
import { getPageCtx } from "@/server/identity";
import {
  holdsAll,
  listArrivals,
  listReportProperties,
  METRIC_PERMISSIONS,
  mayExport,
} from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, METRIC_PERMISSIONS.arrivals)) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/arrivals">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Arrivals" };
}

/** Arrivals (F16.1): expected arrivals in the window, late ones first; the total is the tile's number. */
export default async function ArrivalsReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/arrivals">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const checked = intParam(
    text(query.window),
    1,
    31,
    "Days ahead must be from 1 to 31, so the default was used.",
  );
  const window = checked.value;
  const [properties, list] = await Promise.all([
    orNotFound(listReportProperties(ctx)),
    orNotFound(listArrivals(ctx, { propertyId, window, page: pageParam(query) })),
  ]);
  const base = `/o/${ctx.orgSlug}/reports/arrivals`;

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Arrivals"
        subtitle={`Residents expected to check in before the end of the next ${list.windowDays} ${list.windowDays === 1 ? "day" : "days"}, today included. Late ones started before today.`}
        actions={
          <Link href={`/o/${ctx.orgSlug}`} className={buttonVariants({ variant: "outline" })}>
            Back to Overview
          </Link>
        }
      />
      <form
        method="get"
        className="grid gap-4 sm:grid-cols-[minmax(0,20rem)_10rem_auto] sm:items-end"
      >
        <PropertySelect properties={properties} value={propertyId ?? ""} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="window">Days ahead</Label>
          <input
            id="window"
            name="window"
            type="number"
            min={1}
            max={31}
            defaultValue={window ?? ""}
            placeholder={String(list.windowDays)}
            className={SELECT_CLASS}
          />
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>
      {mayExport(ctx, "arrivals") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="arrivals"
          filters={{ propertyId, window }}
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
        {list.total} expected {list.total === 1 ? "arrival" : "arrivals"}
      </p>
      {list.rows.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title="No arrivals expected">
          Nobody is due to check in within {list.windowDays}{" "}
          {list.windowDays === 1 ? "day" : "days"}.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Expected arrivals</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Property", "Bed", "Resident", "Start date", "Status"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.stayId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>{row.propertyName}</td>
                  <td className={tableClasses.cell}>
                    {row.roomNumber} / {row.bedCode}
                  </td>
                  <td className={tableClasses.cell}>
                    <Link
                      href={`/o/${ctx.orgSlug}/residents/${row.residentId}`}
                      className={LINK_CLASS}
                    >
                      {row.residentName}
                    </Link>
                  </td>
                  <td className={tableClasses.cell}>{formatDay(row.startDate)}</td>
                  <td className={tableClasses.cell}>
                    {row.late ? <Badge variant="destructive">Late</Badge> : "Expected"}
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
        noun="arrivals"
        hrefFor={(page) => hrefWith(base, { property: propertyId, window, page })}
      />
    </div>
  );
}
