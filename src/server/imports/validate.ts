import "server-only";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { importBatches, importRows } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import type { JobHandler } from "../jobs/registry";
import {
  chunkRowsOf,
  clockOf,
  idField,
  loadBatch,
  type DryRunCounts,
  type ImportDeps,
} from "./common";
import type { StagedRow } from "./kinds";
import { kindHandler } from "./registry";

/*
 * The dry run (F5.2, F5.3): judges every row without writing anything but the batch's own rows
 * and counts. A chunk of rows per call (`IMPORT_CHUNK_ROWS`), one lookup per chunk.
 */

export const VALIDATE_JOB = "import.validate";
export const runDryRunSchema = z.strictObject({ batchId: idField });

export interface DryRunStarted {
  batchId: string;
  status: "validating";
  /** The job to kick after commit. */
  jobId: string | null;
}

/**
 * `runDryRun` (`import.manage`): from `mapped` or `validated` (else `INVALID_TRANSITION`) resets
 * the rows' verdicts and enqueues the validation job. A batch already validating is returned as
 * it is. Writes no audit row and no domain row.
 */
export async function runDryRun(
  ctx: AuthzCtx,
  rawInput: z.input<typeof runDryRunSchema>,
  deps: ImportDeps = {},
): Promise<DryRunStarted> {
  const { batchId } = runDryRunSchema.parse(rawInput);
  const clock = clockOf(deps);
  return withTenant(
    ctx,
    async (tx): Promise<DryRunStarted> => {
      const batch = await loadBatch(tx, ctx, batchId, { write: true, lock: "update" });
      if (batch.status === "validating") {
        return { batchId, status: "validating", jobId: batch.jobId };
      }
      if (batch.status !== "mapped" && batch.status !== "validated") {
        throw new AppError("INVALID_TRANSITION", "Map the columns before the dry run.");
      }
      await tx
        .update(importRows)
        .set({ outcome: "pending", errors: [], norm: null, resolution: null })
        .where(and(eq(importRows.batchId, batch.id), eq(importRows.orgId, ctx.orgId)));
      const jobId = await enqueue(tx, {
        orgId: ctx.orgId,
        type: VALIDATE_JOB,
        payload: {
          batchId: batch.id,
          // Ids only: the dry run's scope is the person's, not the system's.
          scope: ctx.propertyScope === "all" ? "all" : ctx.propertyScope.join(","),
        },
        dedupKey: `import:validate:${batch.id}:${clock.now().getTime()}`,
        runAfter: clock.now(),
        maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
      });
      await tx
        .update(importBatches)
        .set({
          status: "validating",
          cursorRow: 0,
          counts: null,
          controlCount: null,
          controlTotalPaise: null,
          lastError: null,
          jobId,
        })
        .where(eq(importBatches.id, batch.id));
      return { batchId, status: "validating", jobId };
    },
    deps.database ?? db(),
  );
}

/** The scope a validation job was given: `all`, or the comma-separated property ids. */
function scopeOf(value: unknown): "all" | string[] {
  const text = typeof value === "string" ? value : "all";
  return text === "all" ? "all" : text.split(",").filter(Boolean);
}

/** Inverts a stored mapping (header → field) to field → header. */
export function headerOfFields(mapping: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [header, field] of Object.entries((mapping ?? {}) as Record<string, string>)) {
    out[field] = header;
  }
  return out;
}

/**
 * The job `import.validate`: one chunk of rows per call, `done: false` until the last. Each row
 * gets its outcome, errors and normalised values in one statement per chunk; the batch ends
 * `validated` with its counts. A row's verdict never depends on the order chunks run in: a
 * duplicate of an earlier row looks at the stored verdicts of earlier rows.
 */
export const handleImportValidate: JobHandler = async (tx, job, context) => {
  const batchId = String(job.payload.batchId ?? "");
  const [batch] = await tx
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .for("update");
  if (!batch || batch.status !== "validating") return { done: true };
  const handler = kindHandler(batch.kind);
  const limit = chunkRowsOf(context.services.limits);

  const rows = await tx
    .select({
      id: importRows.id,
      rowNumber: importRows.rowNumber,
      data: importRows.data,
      norm: importRows.norm,
      resolution: importRows.resolution,
      outcome: importRows.outcome,
    })
    .from(importRows)
    .where(
      and(
        eq(importRows.batchId, batch.id),
        eq(importRows.orgId, batch.orgId),
        gt(importRows.rowNumber, batch.cursorRow),
      ),
    )
    .orderBy(asc(importRows.rowNumber))
    .limit(limit);
  const staged = rows as StagedRow[];

  if (staged.length > 0) {
    const verdicts = await handler.validateChunk(
      {
        tx,
        batch,
        headerOf: headerOfFields(batch.mapping),
        limits: context.services.limits,
        now: context.clock.now(),
        scope: scopeOf(job.payload.scope),
      },
      staged,
    );
    await tx.execute(sql`
      update import_rows r
         set outcome = v.outcome, errors = v.errors, norm = v.norm,
             resolution = case when v.outcome = 'duplicate' then 'skip' else null end
        from jsonb_to_recordset(${JSON.stringify(verdicts)}::jsonb)
             as v(id uuid, outcome text, errors jsonb, norm jsonb)
       where r.id = v.id and r.batch_id = ${batch.id}::uuid`);
  }
  const finished = staged.length < limit;
  const cursorRow = staged.length > 0 ? staged[staged.length - 1]!.rowNumber : batch.cursorRow;
  if (!finished) {
    await tx.update(importBatches).set({ cursorRow }).where(eq(importBatches.id, batch.id));
    return { done: false };
  }
  const batchWide = (await handler.finishValidation?.(tx, batch)) ?? {};
  const { control, ...extra } = batchWide;
  const counts = { ...(await dryRunCounts(tx, batch.id)), ...extra };
  await tx
    .update(importBatches)
    .set({
      status: "validated",
      cursorRow,
      counts,
      controlCount: control?.count ?? null,
      controlTotalPaise: control?.totalPaise ?? null,
    })
    .where(eq(importBatches.id, batch.id));
  return { done: true };
};

/** The batch's counts by outcome, read from its rows. */
export async function dryRunCounts(
  tx: Parameters<JobHandler>[0],
  batchId: string,
): Promise<DryRunCounts> {
  const { rows } = await tx.execute<{ outcome: string; n: number }>(
    sql`select outcome, count(*)::int as n from import_rows
         where batch_id = ${batchId}::uuid group by outcome`,
  );
  const by = new Map(rows.map((r) => [r.outcome, r.n]));
  const n = (key: string) => by.get(key) ?? 0;
  return {
    rows: rows.reduce((sum, r) => sum + r.n, 0),
    valid: n("valid"),
    invalid: n("invalid"),
    duplicate: n("duplicate"),
    exists: n("exists"),
  };
}
