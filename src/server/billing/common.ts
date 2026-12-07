import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { cycleRuns, invoices } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import type { JobLimits } from "../jobs/registry";
import { UUID, notFound, uniqueViolation } from "../inventory/common";

export { UUID, notFound, uniqueViolation };
export { idField } from "../inventory/common";

/**
 * What the billing services need besides the request context; `database`, `clock` and `limits`
 * are for tests (the app reads the system clock and the env module).
 */
export interface BillingDeps {
  database?: Database;
  clock?: Clock;
  limits?: JobLimits;
}

export type InvoiceRecord = typeof invoices.$inferSelect;
export type RunRecord = typeof cycleRuns.$inferSelect;

/** Who did it, for audit rows and the invoice: a member in a role, or the system (null). */
export type Actor = { userId: string; role: AuthzCtx["role"] } | null;

/** Most paise one amount may hold (spec "Amounts"). */
export const PAISE_MAX = 1_000_000_000_000;

/** A calendar date as a form sends it (`2027-01-01`), checked to be a real one. */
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

export function clockOf(deps: BillingDeps): Clock {
  return deps.clock ?? { now: () => new Date() };
}

export function pageSizeOf(deps: BillingDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

export function chunkSizeOf(limits: JobLimits | undefined): number {
  return limits?.BILLING_CHUNK_SIZE ?? env().BILLING_CHUNK_SIZE;
}

/**
 * A cycle run by id for `permission`, inside the tenant transaction, optionally locked. The role
 * is checked first (no query for one without it); another organisation's run, an unknown id and
 * a run of a property outside the caller's scope are all `NOT_FOUND`.
 */
export async function loadRun(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  runId: string,
  lock?: "update",
): Promise<RunRecord> {
  authorize(ctx, permission);
  if (!UUID.test(runId)) throw notFound();
  const query = tx
    .select()
    .from(cycleRuns)
    .where(and(eq(cycleRuns.id, runId), eq(cycleRuns.orgId, ctx.orgId)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: row.propertyId });
  return row;
}

/**
 * An invoice by id for `permission` (staff), inside the tenant transaction, optionally locked.
 * The role is checked first; another organisation's invoice, an unknown id and one of a
 * property outside the caller's scope are `NOT_FOUND`. A resident (◐) is refused here: their
 * own invoices are read through the portal queries.
 */
export async function loadInvoice(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  invoiceId: string,
  lock?: "update",
): Promise<InvoiceRecord> {
  if (authorize(ctx, permission) !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  if (!UUID.test(invoiceId)) throw notFound();
  const query = tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, ctx.orgId)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: row.propertyId });
  return row;
}
