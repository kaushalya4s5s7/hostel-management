import "server-only";
import { and, eq } from "drizzle-orm";
import { formatInstant } from "@/lib/dates";
import { organizations, reportExports } from "../../db/schema";
import type { Transaction } from "../../db/tenant";
import { env } from "../../env";
import { getStorage, newStorageKey } from "../../files";
import type { JobDeadHook, JobHandler } from "../../jobs/registry";
import { CATALOGUE, type ReportFilters } from "./catalogue";
import { currentContextOf, FORMAT_TYPES, mayExport, scopeCovers, type StoredScope } from "./common";
import { REPORT_EXPORT_JOB } from "./constants";
import { csvSink } from "./writers/csv";
import type { RowSink } from "./writers/types";
import { xlsxSink } from "./writers/xlsx";

export { REPORT_EXPORT_JOB };

/** Rows read per page while streaming a file. */
export const EXPORT_BATCH_ROWS = 1000;

async function fail(
  tx: Transaction,
  exportId: string,
  orgId: string,
  reason: "forbidden" | "timeout" | "storage" | "internal",
): Promise<void> {
  await tx
    .update(reportExports)
    .set({ status: "failed", failureReason: reason, storageKey: null, sizeBytes: null })
    .where(and(eq(reportExports.id, exportId), eq(reportExports.orgId, orgId)));
}

/**
 * The job `report.export` (A136): re-checks that the requester is still an active member whose
 * role and scope allow the report and the scope the file was made for (else `failed` /
 * `forbidden`, nothing stored), reads the rows with the drill-down's own query at the request's
 * instant in pages, and streams the file to private storage. One attempt must finish within the
 * runner's budget (`timeout` otherwise). A throw rolls everything back, the writer is aborted
 * (no object is left) and the runner retries; the last failed attempt ends `failed` / `internal`.
 */
export const handleReportExport: JobHandler = async (tx, job, context) => {
  const exportId = String(job.payload.exportId ?? "");
  const [row] = await tx
    .select()
    .from(reportExports)
    .where(and(eq(reportExports.id, exportId), eq(reportExports.orgId, job.orgId)))
    .for("update");
  if (!row || row.status === "ready" || row.status === "failed") return { done: true };

  const def = CATALOGUE[row.report];
  const { scope, ...filters } = row.filters as ReportFilters & { scope: StoredScope };
  const member = await currentContextOf(tx, job.orgId, row.requestedBy);
  if (!member || !mayExport(member, row.report) || !scopeCovers(member, scope)) {
    await fail(tx, row.id, job.orgId, "forbidden");
    return { done: true };
  }
  // The file covers the scope it was requested for, not whatever the member may see now.
  const ctx = { ...member, propertyScope: scope };
  await tx.update(reportExports).set({ status: "running" }).where(eq(reportExports.id, row.id));

  const configured = context.services.exportLimits;
  const limits = {
    EXPORT_MAX_ROWS: configured?.EXPORT_MAX_ROWS ?? env().EXPORT_MAX_ROWS,
    EXPORT_PDF_MAX_ROWS: configured?.EXPORT_PDF_MAX_ROWS ?? env().EXPORT_PDF_MAX_ROWS,
  };
  const storage = context.services.storage ?? getStorage();
  const key = newStorageKey(job.orgId);
  const opened = await def.open(tx, ctx, filters, row.asOf);
  const maxRows = row.format === "pdf" ? limits.EXPORT_PDF_MAX_ROWS : limits.EXPORT_MAX_ROWS;
  if (opened.count > maxRows) {
    await fail(tx, row.id, job.orgId, "internal");
    return { done: true };
  }
  const [org] = await tx
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, job.orgId));

  const out = await storage.writeObject(key, FORMAT_TYPES[row.format].contentType);
  try {
    const sink: RowSink =
      row.format === "csv"
        ? await csvSink(out, def.columns)
        : row.format === "xlsx"
          ? await xlsxSink(out, def.columns, def.title)
          : // Loaded only for a PDF: plain Node (the demo seed script) can't load .tsx files.
            (await import("./writers/pdf")).pdfSink(out, def.columns, {
              title: def.title,
              orgName: org?.name ?? "",
              filters: def.describe(filters),
              asOf: formatInstant(row.asOf),
              asOfIso: row.asOf.toISOString(),
            });
    for (let offset = 0; offset < opened.count; offset += EXPORT_BATCH_ROWS) {
      if (Date.now() > context.deadline) {
        await out.abort();
        await fail(tx, row.id, job.orgId, "timeout");
        return { done: true };
      }
      await sink.write(await opened.read(offset, EXPORT_BATCH_ROWS));
    }
    await sink.end();
    const { sizeBytes } = await out.finish();
    await tx
      .update(reportExports)
      .set({
        status: "ready",
        rowCount: opened.count,
        sizeBytes,
        storageKey: key,
        readyAt: context.clock.now(),
      })
      .where(eq(reportExports.id, row.id));
    return { done: true };
  } catch (error) {
    await out.abort().catch(() => {});
    throw error;
  }
};

/** The last attempt failed: the export ends `failed` with `internal` (its own transaction). */
export const failExportOfDeadJob: JobDeadHook = async (tx, job) => {
  const exportId = String(job.payload.exportId ?? "");
  await fail(tx, exportId, job.orgId, "internal");
};
