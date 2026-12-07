"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  confirmExit,
  confirmExitSchema,
  type ConfirmedExit,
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
