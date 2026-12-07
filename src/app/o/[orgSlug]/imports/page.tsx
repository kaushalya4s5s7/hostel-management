import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { IMPORT_KIND_LABELS } from "@/lib/imports/fields";
import { IMPORT_STATUS_LABELS } from "@/lib/imports/labels";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listImports } from "@/server/imports";
import { orNotFound } from "../properties/page-guard";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "import.manage")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/imports">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Imports" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * Imports (F5, `import.manage`): the batches of the organisation, newest first, 20 to a page,
 * and "New import". Wardens, maintenance and residents get the 403 page.
 */
export default async function ImportsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/imports">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const pageNumber = Number(typeof query.page === "string" ? query.page : "1");
  const list = await orNotFound(
    listImports(ctx, { page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1 }),
  );
  const base = `/o/${ctx.orgSlug}/imports`;
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));
  return (
    <div className="flex max-w-6xl flex-col gap-8">
      <PageHeader
        title="Imports"
        subtitle="Bring rooms, residents and opening dues in from a spreadsheet."
        actions={
          roleAllows(ctx.role, "import.manage") ? (
            <Link href={`${base}/new`} className={buttonVariants()}>
              New import
            </Link>
          ) : null
        }
      />
      {list.batches.length === 0 ? (
        <EmptyState
          title="No imports yet"
          action={
            <Link href={`${base}/new`} className={buttonVariants()}>
              New import
            </Link>
          }
        >
          Upload a CSV or Excel file and see every row checked before anything is saved.
        </EmptyState>
      ) : (
        <>
          <div className={tableClasses.panel}>
            <table className={tableClasses.table}>
              <caption className="sr-only">Imports, newest first</caption>
              <thead className={tableClasses.head}>
                <tr>
                  {["File", "Kind", "Property", "Status", "Rows", "By", "When"].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.batches.map((batch) => (
                  <tr key={batch.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link href={`${base}/${batch.id}`} className={LINK_CLASS}>
                        {batch.fileName}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>{IMPORT_KIND_LABELS[batch.kind]}</td>
                    <td className={tableClasses.cell}>{batch.propertyName}</td>
                    <td className={tableClasses.cell}>
                      <Badge variant={batch.status === "failed" ? "destructive" : "secondary"}>
                        {IMPORT_STATUS_LABELS[batch.status]}
                      </Badge>
                    </td>
                    <td className={tableClasses.cell}>
                      {batch.counts?.created !== undefined
                        ? `${batch.counts.created} of ${batch.rowCount}`
                        : batch.rowCount}
                    </td>
                    <td className={tableClasses.cell}>{batch.createdByName}</td>
                    <td className={tableClasses.cell}>
                      <time dateTime={batch.createdAt.toISOString()}>
                        {batch.createdAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {lastPage > 1 ? (
            <nav aria-label="Pages" className="flex items-center gap-4 text-sm">
              {list.page > 1 ? (
                <Link
                  href={list.page === 2 ? base : `${base}?page=${list.page - 1}`}
                  className={LINK_CLASS}
                >
                  Previous
                </Link>
              ) : null}
              <span>
                Page {list.page} of {lastPage}
              </span>
              {list.page < lastPage ? (
                <Link href={`${base}?page=${list.page + 1}`} className={LINK_CLASS}>
                  Next
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
