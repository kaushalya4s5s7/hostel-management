import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { ExportPanel } from "@/components/account/export-panel";
import { PageHeader } from "@/components/layout/page-header";
import { listOrgExports, orgExportSettings } from "@/server/export";
import { getPageCtx, roleAllows } from "@/server/identity";
import { requestOrgExportAction } from "./actions";

export const metadata: Metadata = { title: "Account and data" };

/**
 * Account & data (F17.2, `org.export`: owners only): the organisation export, and later its
 * closure. Other staff get the 403 page; a support context gets the 404 (it never sees this).
 * The page works in every status, so a lapsed or closed organisation can still export.
 */
export default async function AccountPage({ params }: PageProps<"/o/[orgSlug]/account">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (ctx.support) notFound();
  if (!roleAllows(ctx.role, "org.export")) forbidden();
  const exports = await listOrgExports(ctx);
  const { keepDays, maxPerDay } = orgExportSettings();
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Account and data"
        subtitle={<>Take your records with you, or close {ctx.orgName}.</>}
      />
      <div className="mt-8 flex flex-col gap-8">
        <ExportPanel
          orgSlug={ctx.orgSlug}
          keepDays={keepDays}
          maxPerDay={maxPerDay}
          supportHref={`/o/${ctx.orgSlug}/support`}
          submit={requestOrgExportAction}
          exports={exports.map((row) => ({
            id: row.id,
            status: row.status,
            failureReason: row.failureReason,
            requestedAt: row.requestedAt.toISOString(),
            sizeBytes: row.sizeBytes,
            rows: row.rows,
            downloadable: row.downloadable,
            expiresAt: row.expiresAt?.toISOString() ?? null,
          }))}
        />
      </div>
    </div>
  );
}
