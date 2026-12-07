"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import {
  addStayCharge,
  approveCorrection,
  approveCorrectionSchema,
  archiveChargeTemplate,
  archiveChargeTemplateSchema,
  continueCycleRun,
  createAdjustment,
  createAdjustmentSchema,
  endStayCharge,
  endStayChargeSchema,
  getRun,
  issueAdhocInvoice,
  issueAdhocInvoiceSchema,
  previewCycleRun,
  rejectCorrection,
  rejectCorrectionSchema,
  runIdSchema,
  setBillingSettings,
  setBillingSettingsSchema,
  startCycleRun,
  startCycleRunSchema,
  upsertChargeTemplate,
  voidInvoice,
  voidInvoiceSchema,
  type AddedStayCharge,
  type BillingSettingsChange,
  type CorrectionOutcome,
  type IssuedAdhoc,
  type SavedTemplate,
  type RunPreview,
  type RunView,
  type StartedRun,
} from "@/server/billing";
import { getCtx } from "@/server/identity";
import { kickJobs } from "@/server/jobs";

/*
 * Billing actions (doc 03 §3.3). Each resolves the context from the organisation slug first; the
 * service authorises, scopes and audits. A write that enqueued work kicks its jobs after commit,
 * for at most JOB_KICK_SECONDS: correctness never depends on it (ADR-023).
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

// The charge schemas are unions (a template or custom fields); the shape is checked here by the
// organisation slug alone and the service applies the real schema, whose errors come back as
// field errors.
const anyInput = z.looseObject({ orgSlug });

const saveTemplate = action(anyInput, async ({ orgSlug, ...input }) =>
  upsertChargeTemplate(await getCtx(orgSlug), input as never),
);

/**
 * `upsertChargeTemplate` (`billing.configure`): creates (`propertyId`) or changes
 * (`templateId`) a template. Errors `VALIDATION_FAILED`, `NAME_TAKEN` (an active template of the
 * property has that name), `NOT_FOUND`, `INVALID_TRANSITION` (archived template or property).
 */
export async function upsertChargeTemplateAction(input: unknown): Promise<Result<SavedTemplate>> {
  return saveTemplate(input);
}

const archiveTemplate = action(
  archiveChargeTemplateSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => archiveChargeTemplate(await getCtx(orgSlug), input),
);

/** `archiveChargeTemplate` (`billing.configure`): already archived → `INVALID_TRANSITION`. */
export async function archiveChargeTemplateAction(
  input: unknown,
): Promise<Result<{ templateId: string }>> {
  return archiveTemplate(input);
}

const addCharge = action(anyInput, async ({ orgSlug, ...input }) =>
  addStayCharge(await getCtx(orgSlug), input as never),
);

/**
 * `addStayCharge` (`billing.configure`): errors `VALIDATION_FAILED` (amount, dates, a start
 * before the stay), `INVALID_TRANSITION` (a hold, an ended stay, an archived template),
 * `NOT_FOUND`. A retry with the same `idempotencyKey` returns the first charge.
 */
export async function addStayChargeAction(input: unknown): Promise<Result<AddedStayCharge>> {
  return addCharge(input);
}

const endCharge = action(endStayChargeSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  endStayCharge(await getCtx(orgSlug), input),
);

/** `endStayCharge` (`billing.configure`): a charge that already ended → `INVALID_TRANSITION`. */
export async function endStayChargeAction(
  input: unknown,
): Promise<Result<{ stayChargeId: string }>> {
  return endCharge(input);
}

const adhoc = action(issueAdhocInvoiceSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  issueAdhocInvoice(await getCtx(orgSlug), input),
);

/**
 * `issueAdhocInvoice` (`billing.invoice`): errors `VALIDATION_FAILED` (a negative total, a past
 * due date, 0 or more than 20 lines, a resident with no checked-in stay in the property),
 * `NOT_FOUND`. A retry with the same `idempotencyKey` returns the first invoice.
 */
export async function issueAdhocInvoiceAction(input: unknown): Promise<Result<IssuedAdhoc>> {
  return adhoc(input);
}

const adjust = action(createAdjustmentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  createAdjustment(await getCtx(orgSlug), input),
);

/**
 * `createAdjustment` (`billing.adjust`): answers `{status: "applied"}` with the new adjustment
 * invoice, or `{status: "pending_approval"}` at or above the approval threshold (a result, not an
 * error). Errors `ADJUSTMENT_EXCEEDS_TOTAL`, `INVALID_TRANSITION` (a void invoice, an adjustment),
 * `VALIDATION_FAILED`, `NOT_FOUND`. A retry with the same `idempotencyKey` returns the first
 * result.
 */
export async function createAdjustmentAction(input: unknown): Promise<Result<CorrectionOutcome>> {
  return adjust(input);
}

const voidIt = action(voidInvoiceSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  voidInvoice(await getCtx(orgSlug), input),
);

/**
 * `voidInvoice` (`billing.adjust`): errors `HAS_ADJUSTMENTS`, `HAS_PAYMENTS`,
 * `INVALID_TRANSITION` (already void), `NOT_FOUND`; `pending_approval` at or above the threshold.
 */
export async function voidInvoiceAction(input: unknown): Promise<Result<CorrectionOutcome>> {
  return voidIt(input);
}

const approve = action(approveCorrectionSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  approveCorrection(await getCtx(orgSlug), input),
);

/**
 * `approveCorrection` (`billing.adjust`): errors `SELF_APPROVAL_NOT_ALLOWED` (403: the requester),
 * `INVALID_TRANSITION` (already decided), `ADJUSTMENT_EXCEEDS_TOTAL`, `HAS_ADJUSTMENTS`,
 * `NOT_FOUND`.
 */
export async function approveCorrectionAction(input: unknown): Promise<Result<CorrectionOutcome>> {
  return approve(input);
}

const reject = action(rejectCorrectionSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  rejectCorrection(await getCtx(orgSlug), input),
);

/** `rejectCorrection` (`billing.adjust`): a reason is required; nothing is issued. */
export async function rejectCorrectionAction(
  input: unknown,
): Promise<Result<{ correctionId: string; status: "rejected" }>> {
  return reject(input);
}
