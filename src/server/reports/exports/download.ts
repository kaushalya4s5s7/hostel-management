import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../../adapters/clock";
import { recordAudit } from "../../audit/record";
import { db, type Database } from "../../db/client";
import { reportExports } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import { env } from "../../env";
import { getStorage, type FileStorage } from "../../files";
import { authorize, type AuthzCtx } from "../../identity/authorize";
import { notFound, UUID } from "../../inventory/common";
import { kickJobs } from "../../jobs";
import { CATALOGUE, type ReportFilters, type ReportName } from "./catalogue";
import {
  fileNameOf,
  FORMAT_TYPES,
  limitsOf,
  mayExport,
  scopeCovers,
  type ExportFormat,
  type ExportLimits,
  type StoredScope,
} from "./common";

/** Download links live this long: the redirect is followed at once (spec: 60 s). */
export const EXPORT_LINK_SECONDS = 60;
const DAY_MS = 86_400_000;

export interface ExportReadDeps {
  database?: Database;
  clock?: Clock;
  storage?: FileStorage;
  limits?: Partial<ExportLimits> & { PAGE_SIZE?: number; MAX_PAGE_SIZE?: number };
  /** Passed on to the kick. */
  services?: import("../../jobs").JobServices;
}

export type ExportDownload = { status: "ready"; url: string } | { status: "pending" };

/**
 * The authorised download of a report export (AC15): only the member who asked, who still holds
 * `report.export`, the report's permissions and a scope that covers the file; while `ready` and
 * within `EXPORT_KEEP_DAYS` it is a presigned GET valid 60 seconds served as an attachment, one
 * `report_export.downloaded` audit row each time; `queued` or `running` is `pending`. Everything
 * else (another member's, another organisation's, lost permission or scope, failed, expired,
 * unknown) is `NOT_FOUND`.
 */
export async function authorizeExportDownload(
  ctx: AuthzCtx,
  exportId: string,
  deps: ExportReadDeps = {},
): Promise<ExportDownload> {
  if (!UUID.test(exportId)) throw notFound();
  const limits = limitsOf(deps.limits);
  const now = (deps.clock ?? systemClock).now();
  const found = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(reportExports)
        .where(and(eq(reportExports.id, exportId), eq(reportExports.orgId, ctx.orgId)));
      if (!row || row.requestedBy !== ctx.userId) throw notFound();
      if (!mayExport(ctx, row.report)) throw notFound();
      const { scope } = row.filters as { scope: StoredScope };
      if (!scopeCovers(ctx, scope)) throw notFound();
      if (row.status === "queued" || row.status === "running")
        return { row, pending: true as const, url: null };
      const keepMs = limits.EXPORT_KEEP_DAYS * DAY_MS;
      if (
        row.status !== "ready" ||
        !row.storageKey ||
        !row.readyAt ||
        row.readyAt.getTime() + keepMs < now.getTime()
      ) {
        throw notFound();
      }
      // Presign first: if storage fails, the transaction rolls back and no download is audited.
      const url = await (deps.storage ?? getStorage()).presignDownload({
        key: row.storageKey,
        fileName: fileNameOf(row.report, row.format, row.asOf),
        contentType: FORMAT_TYPES[row.format].contentType,
        expiresInSeconds: EXPORT_LINK_SECONDS,
      });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "report_export.downloaded",
        entity: { type: "report_export", id: row.id },
        after: { report: row.report, format: row.format },
      });
      return { row, pending: false, url };
    },
    deps.database ?? db(),
  );
  if (found.pending) return { status: "pending" };
  return { status: "ready", url: found.url };
}

export const listOwnExportsSchema = z.strictObject({
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface ExportView {
  id: string;
  report: ReportName;
  title: string;
  format: ExportFormat;
  filters: string[];
  status: "queued" | "running" | "ready" | "failed";
  failureReason: string | null;
  rowCount: number | null;
  requestedAt: string;
  /** True while a download link can be asked for (ready and not expired). */
  downloadable: boolean;
}

export interface ExportListPage {
  rows: ExportView[];
  total: number;
  page: number;
  pageSize: number;
  /** Whether any is still queued or running (the page keeps polling). */
  working: boolean;
}

/** `listOwnExports` (`report.export`): the member's own exports, newest first, 20 to a page. */
export async function listOwnExports(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listOwnExportsSchema> = {},
  deps: ExportReadDeps = {},
): Promise<ExportListPage> {
  authorize(ctx, "report.export");
  const input = listOwnExportsSchema.parse(rawInput);
  const pageSize = Math.min(
    deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE,
    deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE,
  );
  const page = input.page ?? 1;
  const limits = limitsOf(deps.limits);
  const now = (deps.clock ?? systemClock).now();
  return withTenant(
    ctx,
    async (tx) => {
      const own = and(
        eq(reportExports.orgId, ctx.orgId),
        eq(reportExports.requestedBy, ctx.userId),
      );
      const [counted] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(reportExports)
        .where(own);
      const [busy] = await tx
        .select({ working: sql<number>`count(*)::int` })
        .from(reportExports)
        .where(and(own, inArray(reportExports.status, ["queued", "running"])));
      const rows = await tx
        .select()
        .from(reportExports)
        .where(own)
        .orderBy(desc(reportExports.createdAt), desc(reportExports.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        rows: rows.map((row) => {
          const { scope: _scope, ...filters } = row.filters as ReportFilters & { scope: unknown };
          void _scope;
          return {
            id: row.id,
            report: row.report,
            title: CATALOGUE[row.report].title,
            format: row.format,
            filters: CATALOGUE[row.report].describe(filters),
            status: row.status,
            failureReason: row.failureReason,
            rowCount: row.rowCount,
            requestedAt: row.createdAt.toISOString(),
            downloadable:
              row.status === "ready" &&
              row.readyAt !== null &&
              row.readyAt.getTime() + limits.EXPORT_KEEP_DAYS * DAY_MS >= now.getTime(),
          };
        }),
        total: counted?.n ?? 0,
        page,
        pageSize,
        working: (busy?.working ?? 0) > 0,
      };
    },
    deps.database ?? db(),
    { readOnly: true },
  );
}

/**
 * `continueReportExports` (`report.export`): what Your exports' poll calls. Finds the member's
 * own exports still queued or running and kicks their jobs; correctness never depends on it.
 * Returns how many are still working before the kick.
 */
export async function continueReportExports(
  ctx: AuthzCtx,
  deps: ExportReadDeps = {},
): Promise<{ working: number }> {
  authorize(ctx, "report.export");
  const jobIds = await withTenant(
    ctx,
    async (tx) =>
      (
        await tx
          .select({ jobId: reportExports.jobId })
          .from(reportExports)
          .where(
            and(
              eq(reportExports.orgId, ctx.orgId),
              eq(reportExports.requestedBy, ctx.userId),
              inArray(reportExports.status, ["queued", "running"]),
            ),
          )
      ).flatMap((row) => (row.jobId ? [row.jobId] : [])),
    deps.database ?? db(),
    { readOnly: true },
  );
  await kickJobs(ctx.orgId, jobIds, {
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.database ? { database: deps.database } : {}),
    ...(deps.services ? { services: deps.services } : {}),
  });
  return { working: jobIds.length };
}
