"use server";

import { z } from "zod";
import { holdBed, holdBedSchema, type HoldResult } from "@/server/allocation";
import { action, type Result } from "@/server/errors";
import { getCtx } from "@/server/identity";

/*
 * Allocation actions of a resident's page (doc 03 §3.3: `allocation.manage`, `allocation.checkin`).
 * Each resolves the context from the organisation slug first; the service authorises, scopes,
 * writes the audit row and turns a lost race into its error code.
 */

const orgSlug = z.string().max(64);

const hold = action(holdBedSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  holdBed(await getCtx(orgSlug), input),
);

/** `holdBed`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `RESIDENT_HAS_HOLD`, `ORG_READ_ONLY`. */
export async function holdBedAction(input: unknown): Promise<Result<HoldResult>> {
  return hold(input);
}
