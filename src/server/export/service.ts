import "server-only";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import { orgExports } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { getStorage, newStorageKey, type FileStorage } from "../files";
import { requestLogger, type Logger } from "../logger";
import { countOrgRows, ExportTimeout, writeOrgArchive } from "./generate";

/*
 * The organisation export (F17.2, F17.3; spec subscriptions-part-2): the owner asks for one
 * zip of every record of the organisation, generated in the request within limits (TD100) and
 * downloaded through a 60 s presigned link. `org.export` is a read permission, so all of it
 * works while the organisation is read-only or closed, and never for a support context.
 */

export interface ExportLimits {
  ORG_EXPORT_MAX_ROWS: number;
  ORG_EXPORT_BUDGET_SECONDS: number;
  ORG_EXPORT_MAX_PER_DAY: number;
  ORG_EXPORT_KEEP_DAYS: number;
}

export interface ExportDeps {
  database?: Database;
  clock?: Clock;
  storage?: FileStorage;
  limits?: ExportLimits;
  logger?: Logger;
}

/** What the export services need from the request context (`Ctx` satisfies it). */
export interface ExportCtx extends AuthzCtx {
  orgSlug: string;
  orgName: string;
}

export type ExportStatus = "running" | "ready" | "failed" | "purged";

const DAY_MS = 86_400_000;
const NOT_FOUND = "We couldn't find that.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Seconds a download link lives (spec: 60 s). */
export const DOWNLOAD_LINK_SECONDS = 60;

function resolve(deps: ExportDeps) {
  const limits = deps.limits ?? env();
  return {
    database: deps.database ?? db(),
    clock: deps.clock ?? systemClock,
    storage: deps.storage ?? getStorage(),
    limits,
    budgetMs: limits.ORG_EXPORT_BUDGET_SECONDS * 1000,
    keepMs: limits.ORG_EXPORT_KEEP_DAYS * DAY_MS,
  };
}

/** A structured line with counts and a reason code, never cell values (observability). */
async function logLine(
  deps: ExportDeps,
  level: "info" | "warn",
  message: "export.ready" | "export.failed",
  fields: Record<string, unknown>,
): Promise<void> {
  try {
    const log = deps.logger ?? (await requestLogger());
    log[level](fields, message);
  } catch {
    // Logging is best effort: it never fails an export.
  }
}

function actorOf(ctx: AuthzCtx) {
  return { userId: ctx.userId, role: ctx.role };
}

function isRunningConflict(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" && cause.constraint === "org_exports_one_running";
}

export interface RequestedExport {
  exportId: string;
  status: "running" | "ready" | "failed";
  /** A reason code when `failed`: `timeout`, `storage` or `internal`. */
  failureReason: string | null;
}

/**
 * Asks for an organisation export. In order: permission; stale `running` rows are marked
 * failed; a running export is returned as it is (a retry gets the first result, ADR-008); the
 * daily cap (`RATE_LIMITED`); the row precount (`TOO_MANY_ROWS`); expired archives are deleted;
 * then the export runs and the result (`ready` or `failed`) is returned.
 */
export async function requestOrgExport(
  ctx: ExportCtx,
  deps: ExportDeps = {},
): Promise<RequestedExport> {
  authorize(ctx, "org.export");
  const { database, clock, storage, limits, budgetMs, keepMs } = resolve(deps);
  const now = clock.now();

  // 1. Checks, in one transaction: nothing is stored when a limit refuses the request.
  const checked = await withTenant(
    ctx,
    async (tx) => {
      const stale = await tx
        .update(orgExports)
        .set({ status: "failed", failureReason: "stale" })
        .where(
          and(
            eq(orgExports.orgId, ctx.orgId),
            eq(orgExports.status, "running"),
            lt(orgExports.startedAt, new Date(now.getTime() - 2 * budgetMs)),
          ),
        )
        .returning({ id: orgExports.id });
      for (const row of stale) {
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: actorOf(ctx),
          action: "org_export.failed",
          entity: { type: "org_export", id: row.id },
          after: { reason: "stale" },
        });
      }
      const [running] = await tx
        .select({ id: orgExports.id })
        .from(orgExports)
        .where(and(eq(orgExports.orgId, ctx.orgId), eq(orgExports.status, "running")));
      if (running) return { running: running.id, expired: [] };

      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(orgExports)
        .where(
          and(
            eq(orgExports.orgId, ctx.orgId),
            sql`${orgExports.startedAt} > ${new Date(now.getTime() - DAY_MS)}`,
          ),
        );
      if ((recent?.n ?? 0) >= limits.ORG_EXPORT_MAX_PER_DAY) {
        throw new AppError(
          "RATE_LIMITED",
          `You can prepare ${limits.ORG_EXPORT_MAX_PER_DAY} exports every 24 hours. Try again later, or download a recent export below.`,
        );
      }
      const rows = await countOrgRows(tx, ctx.orgId);
      if (rows > limits.ORG_EXPORT_MAX_ROWS) {
        throw new AppError(
          "TOO_MANY_ROWS",
          `This organisation holds ${rows.toLocaleString("en-IN")} records, more than one export can carry (${limits.ORG_EXPORT_MAX_ROWS.toLocaleString("en-IN")}). Contact support and we will prepare it for you.`,
        );
      }
      const expired = await tx
        .select({ id: orgExports.id, key: orgExports.storageKey })
        .from(orgExports)
        .where(
          and(
            eq(orgExports.orgId, ctx.orgId),
            eq(orgExports.status, "ready"),
            lt(orgExports.readyAt, new Date(now.getTime() - keepMs)),
          ),
        );
      return { running: null, expired };
    },
    database,
  );
  if (checked.running) {
    return { exportId: checked.running, status: "running", failureReason: null };
  }

  // 2. Expired archives: the objects first (idempotent), then the rows say so.
  if (checked.expired.length > 0) {
    await storage.deleteObjects(checked.expired.flatMap((row) => (row.key ? [row.key] : [])));
    await withTenant(
      ctx,
      (tx) =>
        tx
          .update(orgExports)
          .set({ status: "purged", failureReason: "expired" })
          .where(
            and(
              eq(orgExports.orgId, ctx.orgId),
              inArray(
                orgExports.id,
                checked.expired.map((row) => row.id),
              ),
            ),
          ),
      database,
    );
  }

  // 3. The first of the three transactions: the running row and its audit entry.
  let exportId: string;
  try {
    exportId = await withTenant(
      ctx,
      async (tx) => {
        const [row] = await tx
          .insert(orgExports)
          .values({ orgId: ctx.orgId, requestedBy: ctx.userId, startedAt: now })
          .returning({ id: orgExports.id });
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: actorOf(ctx),
          action: "org_export.requested",
          entity: { type: "org_export", id: row!.id },
        });
        return row!.id;
      },
      database,
    );
  } catch (error) {
    // Lost the race for the one running slot: the winner's export is the answer. Mapped outside
    // the failed transaction (R58).
    if (!isRunningConflict(error)) throw error;
    const winner = await withTenant(
      ctx,
      async (tx) => {
        const [row] = await tx
          .select({ id: orgExports.id })
          .from(orgExports)
          .where(and(eq(orgExports.orgId, ctx.orgId), eq(orgExports.status, "running")));
        return row?.id;
      },
      database,
    );
    if (!winner) throw error;
    return { exportId: winner, status: "running", failureReason: null };
  }

  return generateOrgExport(ctx, exportId, deps);
}

/**
 * Runs an export whose `running` row exists: the snapshot transaction writes the zip to
 * storage, then the row is marked `ready`; on any failure the upload is aborted (no object is
 * left), the row is marked `failed` with a reason code and audited. One function, so a job
 * handler can call it unchanged (TD100).
 */
export async function generateOrgExport(
  ctx: ExportCtx,
  exportId: string,
  deps: ExportDeps = {},
): Promise<RequestedExport> {
  const { database, clock, storage, budgetMs } = resolve(deps);
  const started = clock.now();
  const key = newStorageKey(ctx.orgId);
  let finished = false;
  let writer: Awaited<ReturnType<FileStorage["writeObject"]>> | undefined;
  try {
    writer = await storage.writeObject(key, "application/zip");
    const open = writer;
    const result = await withTenant(
      ctx,
      (tx) =>
        writeOrgArchive(tx, ctx.orgId, open, {
          meta: {
            orgName: ctx.orgName,
            orgSlug: ctx.orgSlug,
            requestedBy: ctx.userId,
            generatedAt: started,
          },
          budgetMs,
          clock,
        }),
      database,
      { readOnly: true, isolation: "repeatable read" },
    );
    await writer.finish();
    finished = true;
    const readyAt = clock.now();
    const rowTotal = Object.values(result.rowCounts).reduce((sum, n) => sum + n, 0);
    await withTenant(
      ctx,
      async (tx) => {
        await tx
          .update(orgExports)
          .set({
            status: "ready",
            storageKey: key,
            sizeBytes: result.sizeBytes,
            sha256: result.sha256,
            rowCounts: result.rowCounts,
            readyAt,
          })
          .where(and(eq(orgExports.id, exportId), eq(orgExports.status, "running")));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: actorOf(ctx),
          action: "org_export.ready",
          entity: { type: "org_export", id: exportId },
          after: { rows: rowTotal, bytes: result.sizeBytes, sha256: result.sha256 },
        });
      },
      database,
    );
    await logLine(deps, "info", "export.ready", {
      rows: rowTotal,
      bytes: result.sizeBytes,
      ms: clock.now().getTime() - started.getTime(),
    });
    return { exportId, status: "ready", failureReason: null };
  } catch (error) {
    const reason = error instanceof ExportTimeout ? "timeout" : "internal";
    // Nothing may stay in storage: abort the upload, or delete what was already completed.
    await writer?.abort().catch(() => undefined);
    if (finished) await storage.deleteObjects([key]).catch(() => undefined);
    await withTenant(
      ctx,
      async (tx) => {
        await markFailed(tx, ctx, exportId, reason);
      },
      database,
    );
    await logLine(deps, "warn", "export.failed", {
      reason,
      ms: clock.now().getTime() - started.getTime(),
    });
    return { exportId, status: "failed", failureReason: reason };
  }
}

async function markFailed(tx: Transaction, ctx: AuthzCtx, exportId: string, reason: string) {
  const [row] = await tx
    .update(orgExports)
    .set({ status: "failed", failureReason: reason })
    .where(and(eq(orgExports.id, exportId), eq(orgExports.status, "running")))
    .returning({ id: orgExports.id });
  if (!row) return;
  await recordAudit(tx, {
    orgId: ctx.orgId,
    actor: actorOf(ctx),
    action: "org_export.failed",
    entity: { type: "org_export", id: exportId },
    after: { reason },
  });
}

export interface ExportSummary {
  id: string;
  /** `failed` for a `running` row older than twice the budget (the request was killed). */
  status: ExportStatus;
  failureReason: string | null;
  requestedAt: Date;
  sizeBytes: number | null;
  rows: number | null;
  /** Ready and not older than `ORG_EXPORT_KEEP_DAYS`: "Download" is offered. */
  downloadable: boolean;
  /** When the archive stops being downloadable (ready exports only). */
  expiresAt: Date | null;
}

/** The latest 10 exports of the organisation. */
export async function listOrgExports(
  ctx: AuthzCtx,
  deps: ExportDeps = {},
): Promise<ExportSummary[]> {
  authorize(ctx, "org.export");
  const { database, clock, budgetMs, keepMs } = resolve(deps);
  const now = clock.now().getTime();
  const rows = await withTenant(
    ctx,
    (tx) =>
      tx
        .select()
        .from(orgExports)
        .where(eq(orgExports.orgId, ctx.orgId))
        .orderBy(desc(orgExports.startedAt), desc(orgExports.id))
        .limit(10),
    database,
  );
  return rows.map((row) => {
    const stale = row.status === "running" && now - row.startedAt.getTime() > 2 * budgetMs;
    const expiresAt =
      row.status === "ready" && row.readyAt ? new Date(row.readyAt.getTime() + keepMs) : null;
    const counts = (row.rowCounts ?? null) as Record<string, number> | null;
    return {
      id: row.id,
      status: stale ? "failed" : row.status,
      failureReason: stale ? "stale" : row.failureReason,
      requestedAt: row.startedAt,
      sizeBytes: row.sizeBytes,
      rows: counts ? Object.values(counts).reduce((sum, n) => sum + n, 0) : null,
      downloadable: expiresAt !== null && now < expiresAt.getTime(),
      expiresAt,
    };
  });
}

/** `<slug>-export-<YYYY-MM-DD>.zip`, the date being the archive's (UTC). */
export function exportFileName(slug: string, readyAt: Date): string {
  return `${slug}-export-${readyAt.toISOString().slice(0, 10)}.zip`;
}

/**
 * A 60 s presigned download URL for a ready export, audited `org_export.downloaded`. Everything
 * that is not exactly that is `NOT_FOUND`: another organisation's id, an export that is running,
 * failed, purged or older than `ORG_EXPORT_KEEP_DAYS` (an archive is available until
 * `ready_at + keep days`, exclusive). A non-owner is refused by `authorize` first; the route
 * answers both the same 404.
 */
export async function exportDownload(
  ctx: ExportCtx,
  exportId: string,
  deps: ExportDeps = {},
): Promise<{ url: string }> {
  authorize(ctx, "org.export");
  if (!UUID.test(exportId)) throw new AppError("NOT_FOUND", NOT_FOUND);
  const { database, clock, storage, keepMs } = resolve(deps);
  const now = clock.now();
  return withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(orgExports)
        .where(and(eq(orgExports.id, exportId), eq(orgExports.orgId, ctx.orgId)));
      if (
        !row ||
        row.status !== "ready" ||
        !row.storageKey ||
        !row.readyAt ||
        now.getTime() >= row.readyAt.getTime() + keepMs
      ) {
        throw new AppError("NOT_FOUND", NOT_FOUND);
      }
      const url = await storage.presignDownload({
        key: row.storageKey,
        fileName: exportFileName(ctx.orgSlug, row.readyAt),
        contentType: "application/zip",
        expiresInSeconds: DOWNLOAD_LINK_SECONDS,
      });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: actorOf(ctx),
        action: "org_export.downloaded",
        entity: { type: "org_export", id: row.id },
      });
      return { url };
    },
    database,
  );
}
