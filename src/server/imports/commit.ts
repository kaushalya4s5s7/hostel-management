import "server-only";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { importBatches, importRows, properties } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { getStorage } from "../files";
import type { AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import type { JobDeadHook, JobHandler } from "../jobs/registry";
import { PossibleDuplicateError } from "../residents/duplicates";
import {
  chunkRowsOf,
  clockOf,
  idField,
  loadBatch,
  organisationReadOnly,
  type BatchRecord,
  type DryRunCounts,
  type ImportDeps,
  type RowError,
} from "./common";
import type { StagedRow } from "./kinds";
import { kindHandler } from "./registry";
import { checkCommitConfirmation } from "./settings";
import { dryRunCounts } from "./validate";

/*
 * Commit (F5.3): the confirmed, validated rows become records, a chunk per job call. Each row
 * is written in its own savepoint through the domain function the form uses, so a row that fails
 * now (a bed code taken since the dry run) is marked invalid and the chunk goes on; a chunk that
 * throws rolls back whole and the job retries it, skipping rows that already have their record.
 */

export const COMMIT_JOB = "import.commit";

export const commitImportSchema = z.strictObject({
  batchId: idField,
  /** Opening balances: the count and total the person confirmed from the old system. */
  confirm: z
    .strictObject({ count: z.number().int().min(0), totalPaise: z.number().int().min(0) })
    .optional(),
});

export interface CommitStarted {
  batchId: string;
  status: BatchRecord["status"];
  /** The job to kick after commit; null when the batch needs none. */
  jobId: string | null;
}

/**
 * `commitImport` (`import.manage`, AC4, AC5): allowed from `validated` (else
 * `BATCH_NOT_VALIDATED`) or from `failed` after a commit started (it resumes). A batch with a
 * batch-level error is refused with that code. A batch already committing or committed is
 * returned as it is. Audited `import_batch.commit_started`.
 */
export async function commitImport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof commitImportSchema>,
  deps: ImportDeps = {},
): Promise<CommitStarted> {
  const input = commitImportSchema.parse(rawInput);
  const clock = clockOf(deps);
  return withTenant(
    ctx,
    async (tx): Promise<CommitStarted> => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: true, lock: "update" });
      if (batch.status === "committing" || batch.status === "committed") {
        return { batchId: batch.id, status: batch.status, jobId: batch.jobId };
      }
      const resumed = batch.status === "failed" && batch.commitStartedAt !== null;
      if (batch.status !== "validated" && !resumed) {
        throw new AppError("BATCH_NOT_VALIDATED", "Run the dry run first, then commit.");
      }
      const counts = batch.counts as (DryRunCounts & { blockingError?: string }) | null;
      if (counts?.blockingError) {
        throw new AppError(
          counts.blockingError as "PLAN_LIMIT_BEDS",
          "This import would go over your plan's limit. Nothing was imported.",
        );
      }
      if (!resumed) checkCommitConfirmation(batch, input.confirm);
      const jobId = await enqueue(tx, {
        orgId: ctx.orgId,
        type: COMMIT_JOB,
        payload: { batchId: batch.id },
        dedupKey: resumed
          ? `import:commit:${batch.id}:${clock.now().getTime()}`
          : `import:commit:${batch.id}`,
        runAfter: clock.now(),
        maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
      });
      await tx
        .update(importBatches)
        .set({
          status: "committing",
          cursorRow: 0,
          lastError: null,
          commitStartedAt: batch.commitStartedAt ?? clock.now(),
          jobId,
        })
        .where(eq(importBatches.id, batch.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "import_batch.commit_started",
        entity: { type: "import_batch", id: batch.id },
        propertyId: batch.propertyId,
        after: { kind: batch.kind, resumed, ...(counts ? { counts } : {}) },
      });
      return { batchId: batch.id, status: "committing", jobId };
    },
    deps.database ?? db(),
  );
}

/** A row error from whatever a domain function threw, or null for something unexpected. */
function errorOf(error: unknown): RowError | null {
  if (error instanceof PossibleDuplicateError) {
    return { field: "phone", code: "POSSIBLE_DUPLICATE", message: error.message };
  }
  if (error instanceof AppError) {
    return { field: null, code: error.code, message: error.message };
  }
  return null;
}

async function finishBatch(
  tx: Transaction,
  batch: BatchRecord,
  status: "committed" | "failed",
  reason: string | null,
  now: Date,
  context: Parameters<JobHandler>[2],
): Promise<void> {
  const dry = (batch.counts ?? {}) as Partial<DryRunCounts> & Record<string, unknown>;
  const now_ = await dryRunCounts(tx, batch.id);
  const { rows } = await tx.execute<{ created: number; skipped: number }>(sql`
    select count(*) filter (where target_id is not null)::int as created,
           count(*) filter (where target_id is null and outcome in ('exists', 'duplicate'))::int
             as skipped
      from import_rows where batch_id = ${batch.id}::uuid`);
  const created = rows[0]?.created ?? 0;
  const counts = {
    ...dry,
    rows: now_.rows,
    created,
    skipped: rows[0]?.skipped ?? 0,
    failed: now_.invalid,
    failedAtCommit: Math.max(0, now_.invalid - (dry.invalid ?? 0)),
  };
  await tx
    .update(importBatches)
    .set({
      status,
      counts,
      lastError: reason,
      ...(status === "committed" ? { committedAt: now } : {}),
    })
    .where(eq(importBatches.id, batch.id));
  await recordAudit(tx, {
    orgId: batch.orgId,
    actor: { userId: batch.createdBy, role: batch.createdRole },
    action: status === "committed" ? "import_batch.committed" : "import_batch.failed",
    entity: { type: "import_batch", id: batch.id },
    propertyId: batch.propertyId,
    after: { kind: batch.kind, counts, ...(reason ? { reason } : {}) },
  });
  if (status === "committed" && batch.storageKey) {
    // The file is no longer needed (the rows are staged); the hash stays, so a repeat is known.
    try {
      await (context.services.storage ?? getStorage()).deleteObjects([batch.storageKey]);
      await tx
        .update(importBatches)
        .set({ storageKey: null })
        .where(eq(importBatches.id, batch.id));
    } catch {
      // Best effort: the purge deletes leftovers.
    }
  }
}

/**
 * The job `import.commit`: one chunk of rows per call, `done: false` until the last. A batch
 * whose organisation has turned read-only ends `failed` with `ORG_READ_ONLY`; committing again
 * after renewal resumes it. The cursor and counts are current after every chunk.
 */
export const handleImportCommit: JobHandler = async (tx, job, context) => {
  const batchId = String(job.payload.batchId ?? "");
  const [batch] = await tx
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .for("update");
  if (!batch || batch.status !== "committing") return { done: true };
  const now = context.clock.now();
  const graceDays = context.services.limits?.GRACE_DAYS ?? env().GRACE_DAYS;
  if (await organisationReadOnly(tx, batch.orgId, now, graceDays)) {
    await finishBatch(tx, batch, "failed", "ORG_READ_ONLY", now, context);
    return { done: true };
  }
  const [property] = await tx
    .select({ status: properties.status })
    .from(properties)
    .where(and(eq(properties.id, batch.propertyId), eq(properties.orgId, batch.orgId)));
  if (!property || property.status === "archived") {
    await finishBatch(tx, batch, "failed", "INVALID_TRANSITION", now, context);
    return { done: true };
  }

  const handler = kindHandler(batch.kind);
  const limit = chunkRowsOf(context.services.limits);
  const rows = (await tx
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
        isNull(importRows.targetId),
        or(
          eq(importRows.outcome, "valid"),
          and(eq(importRows.outcome, "duplicate"), eq(importRows.resolution, "create")),
        ),
      ),
    )
    .orderBy(asc(importRows.rowNumber))
    .limit(limit)) as StagedRow[];

  const actor = { userId: batch.createdBy, role: batch.createdRole };
  for (const row of rows) {
    try {
      const targetId = await tx.transaction((savepoint) =>
        handler.commitRow(
          { tx: savepoint, batch, actor, now, limits: context.services.limits },
          row,
        ),
      );
      await tx
        .update(importRows)
        .set({ targetId, committedAt: now })
        .where(eq(importRows.id, row.id));
    } catch (error) {
      const rowError = errorOf(error);
      if (!rowError) throw error;
      await tx
        .update(importRows)
        .set({ outcome: "invalid", errors: [rowError], resolution: null })
        .where(eq(importRows.id, row.id));
    }
  }

  const finished = rows.length < limit;
  if (!finished) {
    await tx
      .update(importBatches)
      .set({ cursorRow: rows[rows.length - 1]!.rowNumber })
      .where(eq(importBatches.id, batch.id));
    return { done: false };
  }
  await finishBatch(tx, batch, "committed", null, now, context);
  return { done: true };
};

/**
 * When a job of a batch dies (attempts exhausted) the batch turns `failed` with the error code;
 * a failed commit offers "Resume". Runs in the job's own transaction.
 */
export const failBatchOfDeadJob: JobDeadHook = async (tx, job, errorLabel) => {
  const [batch] = await tx
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, String(job.payload.batchId ?? "")),
        eq(importBatches.orgId, job.orgId),
      ),
    )
    .for("update");
  if (!batch) return;
  const working = ["parsing", "uploaded", "validating", "committing"];
  if (!working.includes(batch.status)) return;
  if (batch.status === "committing") {
    await tx
      .update(importBatches)
      .set({ status: "failed", lastError: errorLabel })
      .where(eq(importBatches.id, batch.id));
    await recordAudit(tx, {
      orgId: batch.orgId,
      actor: { userId: batch.createdBy, role: batch.createdRole },
      action: "import_batch.failed",
      entity: { type: "import_batch", id: batch.id },
      propertyId: batch.propertyId,
      after: { kind: batch.kind, reason: errorLabel },
    });
  } else {
    await tx
      .update(importBatches)
      .set({ status: "failed", lastError: errorLabel })
      .where(eq(importBatches.id, batch.id));
  }
};
