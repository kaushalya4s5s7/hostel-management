import "server-only";
import { and, eq, lte } from "drizzle-orm";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { residents, stays } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import { UUID, notFound } from "../inventory/common";

export { notFound, UUID };
export { idField } from "../inventory/common";

/** What the allocation services need besides the request context; `database` is for tests. */
export interface AllocationDeps {
  database?: Database;
  /** The only source of "now": hold expiry and "today" in the property's time zone. */
  clock?: Clock;
}

export type StayRecord = typeof stays.$inferSelect;

/** A calendar date as a form sends it (`2026-12-10`), checked to be a real one. */
export const dateField = (label: string) =>
  z
    .string({ error: `Enter ${label}.` })
    .regex(/^\d{4}-\d{2}-\d{2}$/, `Enter ${label} as a date.`)
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
    }, `Enter ${label} as a date.`);

/** The key a retryable write carries (ADR-008): any client-generated string. */
export const idempotencyKeyField = z
  .string({ error: "Reload the page and try again." })
  .trim()
  .min(8, "Reload the page and try again.")
  .max(100, "Reload the page and try again.");

export function validation(field: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

/** `[start,)`: an open-ended period from a calendar date. */
export function openPeriod(start: string): string {
  return `[${start},)`;
}

/** The lower bound of a `daterange` text (`[2026-12-10,)` → `2026-12-10`). */
export function periodStart(period: string): string {
  return /^[[(](\d{4}-\d{2}-\d{2}),/.exec(period)?.[1] ?? "";
}

/** The exclusive upper bound of a `daterange` text, or null while open-ended. */
export function periodEnd(period: string): string | null {
  return /,(\d{4}-\d{2}-\d{2})[)\]]$/.exec(period)?.[1] ?? null;
}

/**
 * Marks this bed's holds whose `hold_expires_at` has passed as `expired` (lazy expiry, ADR-007:
 * no job is needed for correctness). Runs inside the caller's transaction with the bed row
 * locked, before it inserts, so an expired hold never blocks the new row. Returns the ids, which
 * the action names in its audit row.
 */
export async function expireStaleHolds(
  tx: Transaction,
  bedId: string,
  now: Date,
): Promise<string[]> {
  const rows = await tx
    .update(stays)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        eq(stays.bedId, bedId),
        eq(stays.kind, "hold"),
        eq(stays.status, "active"),
        lte(stays.holdExpiresAt, now),
      ),
    )
    .returning({ id: stays.id });
  return rows.map((row) => row.id);
}

/** After a hold, assignment or transfer the resident's scope follows their bed (residents spec). */
export async function followBed(
  tx: Transaction,
  residentId: string,
  propertyId: string,
  now: Date,
): Promise<void> {
  await tx
    .update(residents)
    .set({ preferredPropertyId: propertyId, updatedAt: now })
    .where(eq(residents.id, residentId));
}

/** A database error's SQLSTATE and constraint name, whatever wrapped it. */
function pgError(error: unknown): { code?: string; constraint?: string } {
  return (error as { cause?: { code?: string; constraint?: string } } | null)?.cause ?? {};
}

/** The exclusion constraint a database error violated (SQLSTATE 23P01), or null. */
export function exclusionViolation(error: unknown): string | null {
  const cause = pgError(error);
  return cause.code === "23P01" ? (cause.constraint ?? "") : null;
}

/** The unique index a database error violated (SQLSTATE 23505), or null. */
export function uniqueViolationOf(error: unknown): string | null {
  const cause = pgError(error);
  return cause.code === "23505" ? (cause.constraint ?? "") : null;
}

export const RESIDENT_HAS_STAY_MESSAGE =
  "This resident already has a bed. Transfer them instead of assigning a new one.";
export const BED_TAKEN_MESSAGE = "This bed was just taken. Pick another bed.";

/**
 * Turns an exclusion violation into the error the user should see, **outside** the transaction
 * that failed (the failed statement aborted it, and everything it wrote is gone): the bed's
 * constraint is `BED_UNAVAILABLE`, the resident's `RESIDENT_HAS_STAY`. Anything else is
 * returned unchanged for the caller to rethrow.
 */
export function mapStayConflict(error: unknown): unknown {
  const constraint = exclusionViolation(error);
  if (constraint === "stays_bed_no_overlap") {
    return new AppError("BED_UNAVAILABLE", BED_TAKEN_MESSAGE);
  }
  if (constraint === "stays_resident_no_overlap") {
    return new AppError("RESIDENT_HAS_STAY", RESIDENT_HAS_STAY_MESSAGE);
  }
  return error;
}

/**
 * A stay by id for `permission`, inside the tenant transaction, optionally locked. The role is
 * checked first (no query for a role without it); another organisation's stay, an unknown id
 * and a stay of a property outside the caller's scope are all `NOT_FOUND`.
 */
export async function loadStay(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  stayId: string,
  lock?: "update",
): Promise<StayRecord> {
  authorize(ctx, permission);
  if (!UUID.test(stayId)) throw notFound();
  const query = tx
    .select()
    .from(stays)
    .where(and(eq(stays.id, stayId), eq(stays.orgId, ctx.orgId)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: row.propertyId });
  return row;
}

/** The stay a retried write already created under this idempotency key (ADR-008), if any. */
export async function stayByKey(
  tx: Transaction,
  column: "idempotencyKey" | "checkInKey",
  key: string,
): Promise<StayRecord | undefined> {
  const [row] = await tx.select().from(stays).where(eq(stays[column], key));
  return row;
}
