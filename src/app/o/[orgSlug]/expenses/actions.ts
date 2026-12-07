"use server";

import { z } from "zod";
import {
  confirmExpenseReceiptUpload,
  confirmExpenseReceiptUploadSchema,
  recordExpense,
  recordExpenseSchema,
  requestExpenseReceiptUpload,
  requestExpenseReceiptUploadSchema,
  voidExpense,
  voidExpenseSchema,
  type ReceiptUpload,
  type RecordedExpense,
} from "@/server/expenses";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";

/*
 * Expense actions (doc 03 §3.3, `expense.manage`). Each resolves the context from the
 * organisation slug first; the service authorises, scopes and audits.
 */

const orgSlug = z.string().max(64);

const record = action(recordExpenseSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  recordExpense(await getCtx(orgSlug), input),
);

/**
 * `recordExpense`: errors `VALIDATION_FAILED` (amount, a future date, category, mode, vendor),
 * `FORBIDDEN`, `NOT_FOUND` (property outside the scope), `INVALID_TRANSITION` (archived property),
 * `ORG_READ_ONLY`. A retry with the same `idempotencyKey` returns the first expense.
 */
export async function recordExpenseAction(input: unknown): Promise<Result<RecordedExpense>> {
  return record(input);
}

const voidIt = action(voidExpenseSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  voidExpense(await getCtx(orgSlug), input),
);

/** `voidExpense`: errors `VALIDATION_FAILED` (reason), `NOT_FOUND`, `INVALID_TRANSITION` (already void). */
export async function voidExpenseAction(input: unknown): Promise<Result<{ expenseId: string }>> {
  return voidIt(input);
}

const requestReceipt = action(
  requestExpenseReceiptUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => requestExpenseReceiptUpload(await getCtx(orgSlug), input),
);

/**
 * `requestExpenseReceiptUpload`: errors `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `NOT_FOUND`,
 * `INVALID_TRANSITION` (a receipt is attached already, or the expense is void).
 */
export async function requestExpenseReceiptUploadAction(
  input: unknown,
): Promise<Result<ReceiptUpload>> {
  return requestReceipt(input);
}

const confirmReceipt = action(
  confirmExpenseReceiptUploadSchema.extend({ orgSlug }),
  async ({ orgSlug, ...input }) => confirmExpenseReceiptUpload(await getCtx(orgSlug), input),
);

/** `confirmExpenseReceiptUpload`: errors `UPLOAD_MISSING`, `UPLOAD_MISMATCH`, `NOT_FOUND`. Idempotent. */
export async function confirmExpenseReceiptUploadAction(
  input: unknown,
): Promise<Result<{ documentId: string; expenseId: string; status: string }>> {
  return confirmReceipt(input);
}
