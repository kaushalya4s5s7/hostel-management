"use server";

import { z } from "zod";
import {
  assignBed,
  assignBedSchema,
  cancelAllocation,
  cancelAllocationSchema,
  checkIn,
  checkInSchema,
  transferResident,
  transferResidentSchema,
  type CheckInResult,
  type TransferResult,
  holdBed,
  holdBedSchema,
  type AssignResult,
  type HoldResult,
} from "@/server/allocation";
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

const assign = action(assignBedSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  assignBed(await getCtx(orgSlug), input),
);

/**
 * `assignBed`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `BED_NOT_SELLABLE`,
 * `BED_UNAVAILABLE` ("This bed was just taken. Pick another bed."), `RESIDENT_HAS_STAY`,
 * `ORG_READ_ONLY`. A retry with the same `idempotencyKey` returns the first result.
 */
export async function assignBedAction(input: unknown): Promise<Result<AssignResult>> {
  return assign(input);
}

const cancel = action(cancelAllocationSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  cancelAllocation(await getCtx(orgSlug), input),
);

/** `cancelAllocation`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `ALREADY_CHECKED_IN`, `INVALID_TRANSITION`, `ORG_READ_ONLY`. */
export async function cancelAllocationAction(input: unknown): Promise<Result<{ stayId: string }>> {
  return cancel(input);
}

const checkInRun = action(checkInSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  checkIn(await getCtx(orgSlug), input),
);

/**
 * `checkIn`: errors `VALIDATION_FAILED` (rules not acknowledged, future date), `FORBIDDEN`,
 * `NOT_FOUND`, `ALREADY_CHECKED_IN`, `INVALID_TRANSITION`, `BACKDATE_NOT_ALLOWED`,
 * `BED_UNAVAILABLE`, `ORG_READ_ONLY`. A retry with the same `idempotencyKey` returns the first
 * result.
 */
export async function checkInAction(input: unknown): Promise<Result<CheckInResult>> {
  return checkInRun(input);
}

const transfer = action(transferResidentSchema.extend({ orgSlug }), async ({ orgSlug, ...input }) =>
  transferResident(await getCtx(orgSlug), input),
);

/**
 * `transferResident`: errors `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`,
 * `BED_NOT_SELLABLE`, `BED_UNAVAILABLE`, `EFFECTIVE_DATE_INVALID`, `BACKDATE_NOT_ALLOWED`,
 * `INVALID_TRANSITION`, `ORG_READ_ONLY`. A retry with the same `idempotencyKey` returns the
 * first result.
 */
export async function transferResidentAction(input: unknown): Promise<Result<TransferResult>> {
  return transfer(input);
}
