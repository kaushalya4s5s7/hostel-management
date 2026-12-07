import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { BatchPanel } from "@/components/imports/batch-panel";
import { BatchActions, RowResolution } from "@/components/imports/review-controls";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { IMPORT_KIND_LABELS } from "@/lib/imports/fields";
import { IMPORT_OUTCOME_LABELS } from "@/lib/imports/labels";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getImport, listImportRows } from "@/server/imports";
import { orNotFound } from "../../properties/page-guard";
import {
  cancelImportAction,
  commitImportAction,
  continueImportAction,
  runDryRunAction,
  setImportMappingAction,
  setRowResolutionsAction,
} from "../actions";

async function load(orgSlug: string, batchId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "import.manage")) forbidden();
  const batch = await orNotFound(getImport(ctx, { batchId }));
  return { ctx, batch };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/imports/[batchId]">): Promise<Metadata> {
  const { orgSlug, batchId } = await params;
  const { batch } = await load(orgSlug, batchId);
  return { title: `Import of ${batch.fileName}` };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const OUTCOMES = ["invalid", "duplicate", "exists", "valid"] as const;

/**
 * One batch: its stepper and current step (`BatchPanel`), then the rows with what is wrong next
 * to them, filterable by outcome in the URL (plain GET links, 20 to a page).
 */
export default async function BatchPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/imports/[batchId]">) {
  const { orgSlug, batchId } = await params;
  const { ctx, batch } = await load(orgSlug, batchId);
  const query = await searchParams;
  const outcomeParam = typeof query.outcome === "string" ? query.outcome : "";
  const outcome = (OUTCOMES as readonly string[]).includes(outcomeParam)
    ? (outcomeParam as (typeof OUTCOMES)[number])
    : undefined;
  const pageNumber = Number(typeof query.page === "string" ? query.page : "1");
  const showRows = ["validated", "committing", "committed", "failed"].includes(batch.status);
  const rows = showRows
    ? await orNotFound(
        listImportRows(ctx, {
          batchId,
          outcome,
          page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1,
        }),
      )
    : null;
  const base = `/o/${ctx.orgSlug}/imports/${batch.id}`;
  const hrefFor = (value?: string, page = 1) => {
    const next = new URLSearchParams();
    if (value) next.set("outcome", value);
    if (page > 1) next.set("page", String(page));
    const text = next.toString();
    return text ? `${base}?${text}` : base;
  };
  const lastPage = rows ? Math.max(1, Math.ceil(rows.total / rows.pageSize)) : 1;
  const fieldLabel = new Map(batch.fields.map((field) => [field.key, field.header]));
  const headerOf = (key: string) => Object.entries(batch.mapping).find(([, v]) => v === key)?.[0];

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <Link href={`/o/${ctx.orgSlug}/imports`} className={LINK_CLASS}>
          ← Imports
        </Link>
        <PageHeader
          className="mt-2"
          title={batch.fileName}
          subtitle={`${IMPORT_KIND_LABELS[batch.kind]} for ${batch.propertyName}. Started by ${batch.createdByName}.`}
        />
      </div>
      <BatchPanel
        orgSlug={ctx.orgSlug}
        initial={batch}
        actions={{
          continueImport: continueImportAction,
          setMapping: setImportMappingAction,
          runDryRun: runDryRunAction,
          commit: commitImportAction,
        }}
      />
      <BatchActions
        orgSlug={ctx.orgSlug}
        batchId={batch.id}
        canResolve={
          batch.canWrite && batch.status === "validated" && Number(batch.counts?.duplicate ?? 0) > 0
        }
        canCancel={
          batch.canWrite && !["committing", "committed", "cancelled"].includes(batch.status)
        }
        hasReport={showRows}
        skipAll={setRowResolutionsAction}
        cancel={cancelImportAction}
      />
      {rows ? (
        <section aria-labelledby="rows">
          <h2 id="rows" className="font-heading text-xl font-semibold">
            Rows
          </h2>
          <nav aria-label="Filter rows" className="mt-3 flex flex-wrap gap-x-4">
            <Link
              href={hrefFor()}
              aria-current={!outcome ? "page" : undefined}
              className={LINK_CLASS}
            >
              All
            </Link>
            {OUTCOMES.map((value) => (
              <Link
                key={value}
                href={hrefFor(value)}
                aria-current={outcome === value ? "page" : undefined}
                className={LINK_CLASS}
              >
                {IMPORT_OUTCOME_LABELS[value]}
              </Link>
            ))}
          </nav>
          {rows.rows.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">No rows to show here.</p>
          ) : (
            <div className={`${tableClasses.panel} mt-4`}>
              <table className={tableClasses.table}>
                <caption className="sr-only">Rows of the file</caption>
                <thead className={tableClasses.head}>
                  <tr>
                    {["Row", "Outcome", "What to know", "Values", "Decision"].map((heading) => (
                      <th key={heading} scope="col" className={tableClasses.th}>
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.rows.map((row) => (
                    <tr key={row.rowNumber} className={tableClasses.row}>
                      <td className={tableClasses.cell}>{row.rowNumber}</td>
                      <td className={tableClasses.cell}>
                        <Badge variant={row.outcome === "invalid" ? "destructive" : "secondary"}>
                          {IMPORT_OUTCOME_LABELS[row.outcome]}
                        </Badge>
                      </td>
                      <td className={tableClasses.cell}>
                        {row.errors.length === 0 ? (
                          <span className="text-muted-foreground">Nothing to fix</span>
                        ) : (
                          <ul className="flex flex-col gap-1">
                            {row.errors.map((error, index) => (
                              <li key={index}>
                                {error.field ? (
                                  <strong className="font-medium">
                                    {fieldLabel.get(error.field) ?? error.field}:{" "}
                                  </strong>
                                ) : null}
                                {error.message}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className={`${tableClasses.cell} text-muted-foreground`}>
                        {batch.fields
                          .filter((field) => field.required)
                          .map((field) => {
                            const header = headerOf(field.key);
                            return header ? (row.data[header] ?? "") : "";
                          })
                          .filter(Boolean)
                          .join(" · ")}
                      </td>
                      <td className={tableClasses.cell}>
                        {row.outcome === "duplicate" &&
                        batch.canWrite &&
                        batch.status === "validated" ? (
                          <RowResolution
                            orgSlug={ctx.orgSlug}
                            batchId={batch.id}
                            rowNumber={row.rowNumber}
                            value={row.resolution ?? "skip"}
                            action={setRowResolutionsAction}
                          />
                        ) : row.outcome === "duplicate" ? (
                          <span className="text-muted-foreground">
                            {row.resolution === "create" ? "Created anyway" : "Skipped"}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {lastPage > 1 ? (
            <nav aria-label="Pages" className="mt-4 flex items-center gap-4 text-sm">
              {rows.page > 1 ? (
                <Link href={hrefFor(outcome, rows.page - 1)} className={LINK_CLASS}>
                  Previous
                </Link>
              ) : null}
              <span>
                Page {rows.page} of {lastPage}
              </span>
              {rows.page < lastPage ? (
                <Link href={hrefFor(outcome, rows.page + 1)} className={LINK_CLASS}>
                  Next
                </Link>
              ) : null}
            </nav>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
