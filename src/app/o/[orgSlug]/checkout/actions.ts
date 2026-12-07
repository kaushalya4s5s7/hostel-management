"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  confirmExit,
  confirmExitSchema,
  confirmSettlementEvidenceUpload,
  confirmSettlementEvidenceUploadSchema,
  approveSettlement,
  approveSettlementSchema,
  prepareSettlement,
  prepareSettlementSchema,
  recordRefund,
  recordRefundSchema,
  type RecordedRefund,
  returnSettlement,
  returnSettlementSchema,
  submitSettlement,
  submitSettlementSchema,
  type ApprovedSettlement,
  type SettlementTransition,
  requestSettlementEvidenceUpload,
  requestSettlementEvidenceUploadSchema,
  type ConfirmedExit,
  type EvidenceUpload,
  type PreparedSettlement,
  submitNotice,
  submitNoticeSchema,
  withdrawNotice,
  withdrawNoticeSchema,
  type SubmittedNotice,
  type WithdrawnNotice,
} from "@/server/settlement";

/*
 * Staff actions of the Checkout section (doc 03 §3.3: `submitNotice` on a resident's behalf,
 * `withdrawNotice`). Each resolves the context from the organisation slug first; the service
 * authorises, scopes and writes the audit row.
 */

const orgSlug = z.string().max(64);

const submit = action(submitNoticeSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  submitNotice(await getCtx(orgSlug), input),
);

/**
 * `submitNotice` for a resident: errors `VALIDATION_FAILED` (a reason is required), `FORBIDDEN`,
 * `NOT_FOUND`, `INVALID_TRANSITION`, `NOTICE_EXISTS`, `ORG_READ_ONLY`. A retry with the same
 * `idempotencyKey` returns the first notice.
 */
export async function submitNoticeAction(input: unknown): Promise<Result<SubmittedNotice>> {
  return submit(input);
}

const withdraw = action(withdrawNoticeSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  withdrawNotice(await getCtx(orgSlug), input),
);

/** `withdrawNotice`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `ORG_READ_ONLY`. */
export async function withdrawNoticeAction(input: unknown): Promise<Result<WithdrawnNotice>> {
  return withdraw(input);
}

const exit = action(confirmExitSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  confirmExit(await getCtx(orgSlug), input),
);

/**
 * `confirmExit`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`,
 * `NOTICE_REQUIRED`, `BACKDATE_NOT_ALLOWED`, `ORG_READ_ONLY`. A retry with the same
 * `idempotencyKey` returns the first result.
 */
export async function confirmExitAction(input: unknown): Promise<Result<ConfirmedExit>> {
  return exit(input);
}

const prepare = action(prepareSettlementSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  prepareSettlement(await getCtx(orgSlug), input),
);

/**
 * `prepareSettlement`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`,
 * `DEDUCTIONS_EXCEED_DEPOSIT`, `ORG_READ_ONLY`.
 */
export async function prepareSettlementAction(input: unknown): Promise<Result<PreparedSettlement>> {
  return prepare(input);
}

const evidenceRequest = action(
  requestSettlementEvidenceUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => requestSettlementEvidenceUpload(await getCtx(orgSlug), input),
);

/** `requestSettlementEvidenceUpload`: `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, … */
export async function requestSettlementEvidenceUploadAction(
  input: unknown,
): Promise<Result<EvidenceUpload>> {
  return evidenceRequest(input);
}

const evidenceConfirm = action(
  confirmSettlementEvidenceUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => confirmSettlementEvidenceUpload(await getCtx(orgSlug), input),
);

/** `confirmSettlementEvidenceUpload`: `UPLOAD_MISSING`, `UPLOAD_MISMATCH`, `TOO_MANY_FILES`, … */
export async function confirmSettlementEvidenceUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; status: string }>> {
  return evidenceConfirm(input);
}

const submitForApproval = action(
  submitSettlementSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => submitSettlement(await getCtx(orgSlug), input),
);

/** `submitSettlement`: `EXIT_NOT_CONFIRMED`, `VALIDATION_FAILED`, `DEDUCTIONS_EXCEED_DEPOSIT`, … */
export async function submitSettlementAction(
  input: unknown,
): Promise<Result<SettlementTransition>> {
  return submitForApproval(input);
}

const giveBack = action(returnSettlementSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  returnSettlement(await getCtx(orgSlug), input),
);

/** `returnSettlement` (an approver): `VALIDATION_FAILED`, `INVALID_TRANSITION`, `FORBIDDEN`, … */
export async function returnSettlementAction(
  input: unknown,
): Promise<Result<SettlementTransition>> {
  return giveBack(input);
}

const approve = action(approveSettlementSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  approveSettlement(await getCtx(orgSlug), input),
);

/**
 * `approveSettlement` (an approver): `SETTLEMENT_CHANGED`, `SELF_APPROVAL_NOT_ALLOWED`,
 * `DEDUCTIONS_EXCEED_DEPOSIT`, `INVALID_TRANSITION`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function approveSettlementAction(input: unknown): Promise<Result<ApprovedSettlement>> {
  return approve(input);
}

const refund = action(recordRefundSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  recordRefund(await getCtx(orgSlug), input),
);

/**
 * `recordRefund`: `NOT_APPROVED`, `ALREADY_REFUNDED`, `REFUND_EXCEEDS_BALANCE`, `VALIDATION_FAILED`,
 * `FORBIDDEN`, `NOT_FOUND`, `ORG_READ_ONLY`. A retry with the same `idempotencyKey` returns the
 * first refund.
 */
export async function recordRefundAction(input: unknown): Promise<Result<RecordedRefund>> {
  return refund(input);
}
