"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import {
  continueCycleRun,
  getRun,
  previewCycleRun,
  runIdSchema,
  setBillingSettings,
  setBillingSettingsSchema,
  startCycleRun,
  startCycleRunSchema,
  type BillingSettingsChange,
  type RunPreview,
  type RunView,
  type StartedRun,
} from "@/server/billing";
import { getCtx } from "@/server/identity";
import { kickJobs } from "@/server/jobs";

/*
 * Billing actions (doc 03 §3.3). Each resolves the context from the organisation slug first; the
 * service authorises, scopes and audits. A write that enqueued work kicks its jobs after commit,
 * for at most JOB_KICK_SECONDS: correctness never depends on it (ADR-B5).
 */

const orgSlug = z.string().max(64);

const start = action(startCycleRunSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const ctx = await getCtx(orgSlug);
  const started = await startCycleRun(ctx, input);
  if (started.jobId) await kickJobs(ctx.orgId, [started.jobId]);
  return started;
});

/**
 * `startCycleRun` (`billing.run`): errors `VALIDATION_FAILED` (not a billing day, or a period
 * that hasn't started), `NOT_FOUND` (property outside the caller's scope), `INVALID_TRANSITION`
 * (archived property), `ORG_READ_ONLY`. A run already queued or running comes back with
 * `existing: true`; a finished one starts again as a new pass.
 */
export async function startCycleRunAction(input: unknown): Promise<Result<StartedRun>> {
  return start(input);
}

const cont = action(runIdSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) => {
  const ctx = await getCtx(orgSlug);
  const continued = await continueCycleRun(ctx, input);
  if (continued.jobId) await kickJobs(ctx.orgId, [continued.jobId]);
  return getRun(ctx, { runId: continued.runId });
});

/**
 * `continueCycleRun` (`billing.run`): the run page's poll. It kicks the run's job for a few
 * seconds and answers with the run's progress.
 */
export async function continueCycleRunAction(input: unknown): Promise<Result<RunView>> {
  return cont(input);
}

const preview = action(startCycleRunSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  previewCycleRun(await getCtx(orgSlug), input),
);

/**
 * `previewCycleRun` (`billing.run`): what a run would issue, the confirm step of "Start run".
 * Writes nothing. Errors as `startCycleRun`.
 */
export async function previewCycleRunAction(input: unknown): Promise<Result<RunPreview>> {
  return preview(input);
}

const settings = action(
  setBillingSettingsSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => setBillingSettings(await getCtx(orgSlug), input),
);

/**
 * `setBillingSettings` (`billing.configure`): the cycle start month of a property, for runs
 * started after it. Errors `VALIDATION_FAILED` (a month outside 1 to 12), `NOT_FOUND`,
 * `INVALID_TRANSITION` (archived property).
 */
export async function setBillingSettingsAction(
  input: unknown,
): Promise<Result<BillingSettingsChange>> {
  return settings(input);
}
