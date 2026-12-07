import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getPageCtx } from "@/server/identity";
import { holdsAll, METRIC_PERMISSIONS } from "@/server/reports";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, ["report.operations"])) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Reports" };
}

/**
 * Reports (F16, `report.operations`): the lists behind the command centre's numbers. Each list is
 * shown only to roles that hold its data's read permission as well.
 */
export default async function ReportsIndexPage({ params }: PageProps<"/o/[orgSlug]/reports">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const base = `/o/${ctx.orgSlug}/reports`;
  const lists = [
    {
      href: `${base}/occupancy`,
      title: "Occupancy",
      detail: "Every occupied bed with its resident and check-in date.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.occupancy),
    },
    {
      href: `${base}/vacancy`,
      title: "Sellable vacancy",
      detail: "Every bed that can be let today, with its room type and rate.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.vacancy),
    },
    {
      href: `${base}/arrivals`,
      title: "Arrivals",
      detail: "Residents expected to check in soon, late ones first.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.arrivals),
    },
    {
      href: `${base}/departures`,
      title: "Departures",
      detail: "Residents with a notice to leave soon, late ones first.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.departures),
    },
    {
      href: `${base}/overdue`,
      title: "Overdue dues",
      detail: "Invoices past their due date that still have an amount due.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.overdue),
    },
    {
      href: `${base}/tickets`,
      title: "Open tickets",
      detail: "Maintenance tickets that are not resolved yet, emergencies first.",
      allowed: holdsAll(ctx, METRIC_PERMISSIONS.tickets),
    },
    {
      href: `${base}/finance`,
      title: "Finance report",
      detail: "Income billed, money received, dues, deposits and expenses for a date range.",
      allowed: holdsAll(ctx, ["report.finance"]),
    },
    {
      href: `${base}/exports`,
      title: "Your exports",
      detail: "Files you asked for, ready to download for a few days.",
      allowed: holdsAll(ctx, ["report.export"]),
    },
  ].filter((list) => list.allowed);

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <PageHeader
        title="Reports"
        subtitle={`The lists behind the numbers on the Overview of ${ctx.orgName}.`}
      />
      <ul className="grid gap-4 sm:grid-cols-2">
        {lists.map((list) => (
          <li key={list.href}>
            <Link
              href={list.href}
              className="flex h-full min-h-11 flex-col gap-1 rounded-panel border bg-card p-5 transition-colors duration-150 hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none"
            >
              <span className="font-heading text-lg font-semibold">{list.title}</span>
              <span className="text-sm text-muted-foreground">{list.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
