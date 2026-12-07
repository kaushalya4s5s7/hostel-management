import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { FileDown } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { ExportsPoller } from "@/components/reports/exports-poller";
import { LINK_CLASS, Pager } from "@/components/reports/pager";
import { Badge } from "@/components/ui/badge";
import { formatInstant } from "@/lib/dates";
import { hrefWith, pageParam } from "@/lib/reports/params";
import { getPageCtx } from "@/server/identity";
import { holdsAll, listOwnExports } from "@/server/reports";
import { orNotFound } from "../../properties/page-guard";
import { continueReportExportsAction } from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!holdsAll(ctx, ["report.export"])) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/reports/exports">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Your exports" };
}

const STATUS_LABELS = {
  queued: "Waiting",
  running: "Preparing",
  ready: "Ready",
  failed: "Failed",
} as const;
const FORMAT_LABELS = { csv: "CSV", xlsx: "Excel", pdf: "PDF" } as const;
const FAILURES: Record<string, string> = {
  forbidden: "You no longer have access to this report.",
  timeout: "It took too long. Try a narrower filter.",
  storage: "The file could not be saved. Try again.",
  internal: "Something went wrong. Try again.",
};

/** Your exports (A136, `report.export`): your own files, newest first; each can be downloaded for a few days. */
export default async function ExportsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/exports">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const list = await orNotFound(listOwnExports(ctx, { page: pageParam(query) }));
  const base = `/o/${ctx.orgSlug}/reports/exports`;

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageHeader
        title="Your exports"
        subtitle="Files you asked for from a report or the expense list. Each can be downloaded for a few days."
        actions={
          <Link href={`/o/${ctx.orgSlug}/reports`} className={LINK_CLASS}>
            Back to Reports
          </Link>
        }
      />
      <ExportsPoller
        orgSlug={ctx.orgSlug}
        working={list.working}
        kick={continueReportExportsAction}
      />
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {list.working ? "Some files are still being prepared. This page updates by itself." : ""}
      </p>
      {list.rows.length === 0 ? (
        <EmptyState icon={<FileDown />} title="No exports yet">
          Use Export on a report to get a CSV, Excel or PDF file.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <caption className="sr-only">Your exports</caption>
            <thead className={tableClasses.head}>
              <tr>
                {["Report", "Format", "Filters", "Status", "Rows", "Requested", ""].map(
                  (heading, i) => (
                    <th key={i} scope="col" className={tableClasses.th}>
                      {heading || <span className="sr-only">Download</span>}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.id} className={tableClasses.row}>
                  <td className={tableClasses.cell}>{row.title}</td>
                  <td className={tableClasses.cell}>{FORMAT_LABELS[row.format]}</td>
                  <td className={tableClasses.cell}>{row.filters.join(" · ")}</td>
                  <td className={tableClasses.cell}>
                    <Badge variant={row.status === "failed" ? "destructive" : "secondary"}>
                      {STATUS_LABELS[row.status]}
                    </Badge>
                    {row.status === "failed" && row.failureReason ? (
                      <span className="mt-1 block text-[13px] text-muted-foreground">
                        {FAILURES[row.failureReason] ?? FAILURES.internal}
                      </span>
                    ) : null}
                    {row.status === "ready" && !row.downloadable ? (
                      <span className="mt-1 block text-[13px] text-muted-foreground">Expired</span>
                    ) : null}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {row.rowCount ?? ""}
                  </td>
                  <td className={tableClasses.cell}>{formatInstant(new Date(row.requestedAt))}</td>
                  <td className={tableClasses.cell}>
                    {row.downloadable ? (
                      <a
                        href={`/api/exports/${row.id}?org=${encodeURIComponent(ctx.orgSlug)}`}
                        className={LINK_CLASS}
                      >
                        Download
                        <span className="sr-only">
                          {" "}
                          {row.title} as {FORMAT_LABELS[row.format]}
                        </span>
                      </a>
                    ) : null}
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
        noun="exports"
        hrefFor={(page) => hrefWith(base, { page })}
      />
    </div>
  );
}
