"use server";

import { z } from "zod";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";
import {
  continueReportExports,
  requestExport,
  requestExportSchema,
  type RequestedExport,
} from "@/server/reports";

/*
 * Report export actions (doc 03 §3.3, `report.export` plus the report's own permissions). Each
 * resolves the context from the organisation slug first; the service authorises and audits.
 */

const orgSlug = z.string().max(64);

const request = action(requestExportSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  requestExport(await getCtx(orgSlug), input),
);

/**
 * `requestExport`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND` (property outside the
 * scope), `TOO_MANY_ROWS` (narrow the filters, or use CSV or Excel instead of PDF). A retry with
 * the same `idempotencyKey` returns the first export. Works in a read-only organisation.
 */
export async function requestExportAction(input: unknown): Promise<Result<RequestedExport>> {
  return request(input);
}

const keepGoing = action(z.strictObject({ orgSlug }), async ({ orgSlug }) =>
  continueReportExports(await getCtx(orgSlug)),
);

/** `continueReportExports` (`report.export`): the poll of Your exports; kicks pending jobs. */
export async function continueReportExportsAction(
  input: unknown,
): Promise<Result<{ working: number }>> {
  return keepGoing(input);
}
