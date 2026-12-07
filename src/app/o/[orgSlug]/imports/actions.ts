"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import {
  commitImport,
  commitImportSchema,
  confirmImportUpload,
  confirmImportUploadSchema,
  continueImport,
  getImport,
  importIdSchema,
  requestImportUpload,
  requestImportUploadSchema,
  runDryRun,
  runDryRunSchema,
  setImportMapping,
  setImportMappingSchema,
  type BatchView,
  type CommitStarted,
  type ConfirmedUpload,
  type DryRunStarted,
  type ImportUploadTicket,
  type MappedBatch,
} from "@/server/imports";
import { getCtx } from "@/server/identity";
import { kickJobs } from "@/server/jobs";

/*
 * Import actions (spec bulk-import). Each resolves the context from the organisation slug first;
 * the service authorises, scopes and audits. A write that enqueued work kicks its job after
 * commit, for at most JOB_KICK_SECONDS: correctness never depends on it (ADR-023).
 */

const orgSlug = z.string().max(64);

const request = action(
  requestImportUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => requestImportUpload(await getCtx(orgSlug), input),
);

/**
 * `requestImportUpload` (`import.manage` and the kind's own permission): errors
 * `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `NOT_FOUND` (property outside the caller's scope),
 * `FORBIDDEN` (an accountant choosing another kind), `INVALID_TRANSITION` (archived property),
 * `ORG_READ_ONLY`. Answers a presigned POST.
 */
export async function requestImportUploadAction(
  input: unknown,
): Promise<Result<ImportUploadTicket>> {
  return request(input);
}

const confirm = action(
  confirmImportUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => {
    const ctx = await getCtx(orgSlug);
    const confirmed = await confirmImportUpload(ctx, input);
    if (confirmed.jobId) await kickJobs(ctx.orgId, [confirmed.jobId]);
    return confirmed;
  },
);

/**
 * `confirmImportUpload` (`import.manage`): errors `UPLOAD_MISSING`, `UPLOAD_MISMATCH`,
 * `FILE_TOO_LARGE`, `NOT_FOUND`, `ORG_READ_ONLY`. The same file as an earlier batch of its kind
 * answers that batch with `existing: true`.
 */
export async function confirmImportUploadAction(input: unknown): Promise<Result<ConfirmedUpload>> {
  return confirm(input);
}

const mapping = action(setImportMappingSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  setImportMapping(await getCtx(orgSlug), input),
);

/**
 * `setImportMapping` (`import.manage`): errors `VALIDATION_FAILED` (a required field missing or
 * a field mapped twice), `INVALID_TRANSITION`, `NOT_FOUND`, `ORG_READ_ONLY`.
 */
export async function setImportMappingAction(input: unknown): Promise<Result<MappedBatch>> {
  return mapping(input);
}

const dryRun = action(runDryRunSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const ctx = await getCtx(orgSlug);
  const started = await runDryRun(ctx, input);
  if (started.jobId) await kickJobs(ctx.orgId, [started.jobId]);
  return started;
});

/** `runDryRun` (`import.manage`): errors `INVALID_TRANSITION`, `NOT_FOUND`, `ORG_READ_ONLY`. */
export async function runDryRunAction(input: unknown): Promise<Result<DryRunStarted>> {
  return dryRun(input);
}

const commit = action(commitImportSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const ctx = await getCtx(orgSlug);
  const started = await commitImport(ctx, input);
  if (started.jobId) await kickJobs(ctx.orgId, [started.jobId]);
  return started;
});

/**
 * `commitImport` (`import.manage`): errors `BATCH_NOT_VALIDATED`, `PLAN_LIMIT_BEDS`,
 * `TOTALS_MISMATCH`, `NOT_FOUND`, `ORG_READ_ONLY`. A batch already committing or committed is
 * returned as it is.
 */
export async function commitImportAction(input: unknown): Promise<Result<CommitStarted>> {
  return commit(input);
}

const cont = action(importIdSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const ctx = await getCtx(orgSlug);
  const continued = await continueImport(ctx, input);
  if (continued.jobId) await kickJobs(ctx.orgId, [continued.jobId]);
  return getImport(ctx, { batchId: continued.batchId });
});

/**
 * `continueImport` (`import.manage`): the batch page's poll. It kicks the batch's job for a few
 * seconds and answers with the batch as the page shows it.
 */
export async function continueImportAction(input: unknown): Promise<Result<BatchView>> {
  return cont(input);
}
