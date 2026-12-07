import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { BedDouble } from "lucide-react";
import { AsOf } from "@/components/reports/as-of";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { Pager, LINK_CLASS } from "@/components/reports/pager";
import { PropertySelect } from "@/components/reports/property-select";
import { buttonVariants } from "@/components/ui/button";
import { hrefWith, pageParam, propertyParam } from "@/lib/reports/params";
import { formatDay } from "@/lib/stays";
import { ExportButton } from "@/components/reports/export-button";
import { requestExportAction } from "../actions";
import { getPageCtx } from "@/server/identity";
import {
  holdsAll,
  listOccupancy,
  listReportProperties,
  METRIC_PERMISSIONS,
  mayExport,
} from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, METRIC_PERMISSIONS.occupancy)) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/occupancy">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Occupancy" };
}

/** Occupancy (F16.1): one row per occupied bed; the total is the Overview's number. */
export default async function OccupancyReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/occupancy">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const [properties, list] = await Promise.all([
    orNotFound(listReportProperties(ctx)),
    orNotFound(listOccupancy(ctx, { propertyId, page: pageParam(query) })),
  ]);
  const base = `/o/${ctx.orgSlug}/reports/occupancy`;
  const canOpenResident = holdsAll(ctx, ["resident.view"]);

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Occupancy"
        subtitle="Beds with a checked-in resident right now."
        actions={
          <Link href={`/o/${ctx.orgSlug}`} className={buttonVariants({ variant: "outline" })}>
            Back to Overview
          </Link>
        }
      />
      <form method="get" className="grid gap-4 sm:grid-cols-[minmax(0,20rem)_auto] sm:items-end">
        <PropertySelect properties={properties} value={propertyId ?? ""} />
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>
      {mayExport(ctx, "occupancy") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="occupancy"
          filters={{ propertyId }}
          request={requestExportAction}
        />
      ) : null}
      <AsOf iso={list.asOf} />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {list.total} occupied {list.total === 1 ? "bed" : "beds"}
      </p>
      {list.rows.length === 0 ? (
        <EmptyState icon={<BedDouble />} title="No occupied beds">
          Nobody is checked in {propertyId ? "at this property" : "at your properties"} right now.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Occupied beds</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Property", "Room", "Bed", "Resident", "Checked in"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.stayId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <Link
                      href={`/o/${ctx.orgSlug}/properties/${row.propertyId}`}
                      className={LINK_CLASS}
                    >
                      {row.propertyName}
                    </Link>
                  </td>
                  <td className={tableClasses.cell}>{row.roomNumber}</td>
                  <td className={tableClasses.cell}>{row.bedCode}</td>
                  <td className={tableClasses.cell}>
                    {canOpenResident ? (
                      <Link
                        href={`/o/${ctx.orgSlug}/residents/${row.residentId}`}
                        className={LINK_CLASS}
                      >
                        {row.residentName}
                      </Link>
                    ) : (
                      row.residentName
                    )}
                  </td>
                  <td className={tableClasses.cell}>{formatDay(row.checkedInOn)}</td>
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
        noun="beds"
        hrefFor={(page) => hrefWith(base, { property: propertyId, page })}
      />
    </div>
  );
}
