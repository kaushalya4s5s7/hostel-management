import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../../adapters/clock";
import { recordAudit } from "../../audit/record";
import { db, type Database } from "../../db/client";
import { reportExports } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import { AppError } from "../../errors";
import { authorize, type AuthzCtx } from "../../identity/authorize";
import { idempotencyKeyField } from "../../billing/common";
import { enqueue, kickJobs, type JobLimits, type JobServices } from "../../jobs";
import { uniqueViolation } from "../../inventory/common";
import { windowDaysOf } from "../common";
import { CATALOGUE, REPORTS, type ReportName } from "./catalogue";
import { REPORT_EXPORT_JOB } from "./constants";
import { limitsOf, scopeOf, type ExportLimits } from "./common";

export const requestExportSchema = z.strictObject({
  report: z.enum(REPORTS, { error: "Choose a report." }),
  format: z.enum(["csv", "xlsx", "pdf"], { error: "Choose a format." }),
  filters: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: idempotencyKeyField,
});

export interface ExportDeps {
  database?: Database;
  clock?: Clock;
  limits?: Partial<ExportLimits> & { DASHBOARD_WINDOW_DAYS?: number } & JobLimits;
  /** Passed on to the kick (tests give storage and limits). */
  services?: JobServices;
}

export interface RequestedExport {
  exportId: string;
  rowCount: number;
  /** True when this is the result of an earlier request with the same idempotency key. */
  existing: boolean;
}

/**
 * `requestExport` (`report.export` plus the report's own permissions, AC14): validates the
 * filters (the list's own), counts the rows at this instant and refuses too many (`TOO_MANY_ROWS`,
 * nothing stored); otherwise writes a `queued` row, one `report.export` job and one audit row in
 * one transaction, then kicks the job after the commit. A support context is `FORBIDDEN`
 * (`report.export` is not a support permission). Allowed in a read-only organisation. A retry
 * with the same key returns the first export.
 */
export async function requestExport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestExportSchema>,
  deps: ExportDeps = {},
): Promise<RequestedExport> {
  authorize(ctx, "report.export");
  const input = requestExportSchema.parse(rawInput);
  const def = CATALOGUE[input.report as ReportName];
  for (const permission of def.permissions) authorize(ctx, permission);
  const filters = def.parse(input.filters);
  if (
    (input.report === "arrivals" || input.report === "departures") &&
    filters.window === undefined
  ) {
    filters.window = windowDaysOf({ limits: deps.limits as never });
  }
  const limits = limitsOf(deps.limits);
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();
  const now = clock.now();

  const firstOf = (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) =>
    tx
      .select({ id: reportExports.id, rowCount: reportExports.rowCount })
      .from(reportExports)
      .where(
        and(
          eq(reportExports.orgId, ctx.orgId),
          eq(reportExports.idempotencyKey, input.idempotencyKey),
        ),
      );

  const queued: { jobId: string | null } = { jobId: null };
  let result: RequestedExport;
  try {
    result = await withTenant(
      ctx,
      async (tx) => {
        const [first] = await firstOf(tx);
        if (first) return { exportId: first.id, rowCount: first.rowCount ?? 0, existing: true };
        const opened = await def.open(tx, ctx, filters, now);
        if (opened.count > limits.EXPORT_MAX_ROWS) {
          throw new AppError(
            "TOO_MANY_ROWS",
            `This report has ${opened.count} rows, above the limit of ${limits.EXPORT_MAX_ROWS}. Narrow the filters.`,
          );
        }
        if (input.format === "pdf" && opened.count > limits.EXPORT_PDF_MAX_ROWS) {
          throw new AppError("TOO_MANY_ROWS", "Use CSV or Excel for this many rows.");
        }
        const stored = {
          ...filters,
          scope: scopeOf(ctx, filters.propertyId as string | undefined),
        };
        const [row] = await tx
          .insert(reportExports)
          .values({
            orgId: ctx.orgId,
            requestedBy: ctx.userId,
            report: input.report,
            format: input.format,
            filters: stored,
            asOf: now,
            rowCount: opened.count,
            idempotencyKey: input.idempotencyKey,
          })
          .returning({ id: reportExports.id });
        const id = row!.id;
        const jobId = await enqueue(tx, {
          orgId: ctx.orgId,
          type: REPORT_EXPORT_JOB,
          payload: { exportId: id },
          dedupKey: `report_export:${id}`,
          ...(deps.limits?.JOB_MAX_ATTEMPTS ? { maxAttempts: deps.limits.JOB_MAX_ATTEMPTS } : {}),
        });
        queued.jobId = jobId;
        await tx.update(reportExports).set({ jobId }).where(eq(reportExports.id, id));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "report_export.requested",
          entity: { type: "report_export", id },
          // Ids, codes, counts and filters: never names or file names.
          after: {
            report: input.report,
            format: input.format,
            filters: stored,
            rowCount: opened.count,
          },
        });
        return { exportId: id, rowCount: opened.count, existing: false };
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "report_exports_org_idempotency_key") {
      const first = await withTenant(ctx, async (tx) => (await firstOf(tx))[0], database);
      if (first) return { exportId: first.id, rowCount: first.rowCount ?? 0, existing: true };
    }
    throw error;
  }
  if (queued.jobId) {
    await kickJobs(ctx.orgId, [queued.jobId], {
      clock,
      database,
      limits: {
        ...(deps.limits?.JOB_BATCH_SECONDS
          ? { JOB_BATCH_SECONDS: deps.limits.JOB_BATCH_SECONDS }
          : {}),
        ...(deps.limits?.JOB_KICK_SECONDS
          ? { JOB_KICK_SECONDS: deps.limits.JOB_KICK_SECONDS }
          : {}),
      },
      ...(deps.services ? { services: deps.services } : {}),
    });
  }
  return result;
}
