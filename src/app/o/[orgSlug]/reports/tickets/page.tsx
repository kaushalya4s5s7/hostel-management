import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { Wrench } from "lucide-react";
import { AsOf } from "@/components/reports/as-of";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { LINK_CLASS, Pager } from "@/components/reports/pager";
import { PropertySelect, SELECT_CLASS } from "@/components/reports/property-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { UnusableFilters } from "@/components/unusable-filters";
import { unusableFilters, unusablePage } from "@/lib/list-filters";
import { hrefWith, pageParam, propertyParam, text } from "@/lib/reports/params";
import { ExportButton } from "@/components/reports/export-button";
import { requestExportAction } from "../actions";
import { getPageCtx } from "@/server/identity";
import {
  holdsAll,
  listReportProperties,
  listTickets,
  METRIC_PERMISSIONS,
  TICKET_PRIORITIES,
  type TicketPriority,
  mayExport,
} from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, METRIC_PERMISSIONS.tickets)) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/tickets">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Open tickets" };
}

const PRIORITY_LABELS: Record<TicketPriority, string> = {
  emergency: "Emergency",
  high: "High",
  normal: "Normal",
  low: "Low",
};
const STATUS_LABELS: Record<string, string> = {
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  reopened: "Reopened",
};

/** Open tickets (F16.1): unresolved tickets, emergencies first; the total is the tile's number. */
export default async function TicketsReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/tickets">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const propertyId = propertyParam(query);
  const priority = TICKET_PRIORITIES.find((value) => value === text(query.priority));
  const [properties, list] = await Promise.all([
    orNotFound(listReportProperties(ctx)),
    orNotFound(listTickets(ctx, { propertyId, priority, page: pageParam(query) })),
  ]);
  const base = `/o/${ctx.orgSlug}/reports/tickets`;
  const unusable = [
    ...unusableFilters([
      { label: "Property", value: text(query.property), allowed: propertyId ? [propertyId] : [] },
      { label: "Priority", value: text(query.priority), allowed: TICKET_PRIORITIES },
    ]),
    ...(unusablePage(text(query.page)) ? ["Page"] : []),
  ];

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Open tickets"
        subtitle="Tickets that are open, assigned, in progress or reopened. Emergencies first, then the oldest."
        actions={
          <Link href={`/o/${ctx.orgSlug}`} className={buttonVariants({ variant: "outline" })}>
            Back to Overview
          </Link>
        }
      />
      <UnusableFilters labels={unusable} href={base} linkLabel="Show all open tickets" />
      <form
        method="get"
        className="grid gap-4 sm:grid-cols-[minmax(0,20rem)_12rem_auto] sm:items-end"
      >
        <PropertySelect properties={properties} value={propertyId ?? ""} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="priority">Priority</Label>
          <select
            id="priority"
            name="priority"
            defaultValue={priority ?? ""}
            className={SELECT_CLASS}
          >
            <option value="">Any</option>
            {TICKET_PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {PRIORITY_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Apply
        </button>
      </form>
      {mayExport(ctx, "tickets") && !ctx.support ? (
        <ExportButton
          orgSlug={ctx.orgSlug}
          report="tickets"
          filters={{ propertyId, priority }}
          request={requestExportAction}
        />
      ) : null}
      <AsOf iso={list.asOf} />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {list.total} open {list.total === 1 ? "ticket" : "tickets"}
      </p>
      {list.rows.length === 0 ? (
        <EmptyState icon={<Wrench />} title="No open tickets">
          Every ticket is resolved or closed.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Open tickets</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Ticket", "Property", "Priority", "Status", "Assignee"].map((heading) => (
                  <th key={heading} scope="col" className={tableClasses.th}>
                    {heading}
                  </th>
                ))}
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Age (days)
                </th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.ticketId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <Link
                      href={`/o/${ctx.orgSlug}/maintenance/${row.ticketId}`}
                      className={LINK_CLASS}
                    >
                      {row.title}
                    </Link>
                  </td>
                  <td className={tableClasses.cell}>{row.propertyName}</td>
                  <td className={tableClasses.cell}>
                    <Badge variant={row.priority === "emergency" ? "destructive" : "secondary"}>
                      {PRIORITY_LABELS[row.priority]}
                    </Badge>
                  </td>
                  <td className={tableClasses.cell}>{STATUS_LABELS[row.status] ?? row.status}</td>
                  <td className={tableClasses.cell}>{row.assigneeName ?? "Unassigned"}</td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>{row.ageDays}</td>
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
        noun="tickets"
        hrefFor={(page) => hrefWith(base, { property: propertyId, priority, page })}
      />
    </div>
  );
}
