import "server-only";
import { and, eq } from "drizzle-orm";
import type { Clock } from "../adapters/clock";
import { systemClock } from "../adapters/clock";
import type { Database } from "../db/client";
import { expenses } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import type { FileStorage } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import { notFound, UUID } from "../inventory/common";

export { notFound, UUID };
export { idField, uniqueViolation } from "../inventory/common";
export { dateField, idempotencyKeyField, validation } from "../billing/common";

/**
 * What the expense services need besides the request context; `database`, `clock`, `limits` and
 * `storage` are for tests (the app reads the system clock, the env module and the configured
 * storage).
 */
export interface ExpensesDeps {
  database?: Database;
  clock?: Clock;
  limits?: { PAGE_SIZE?: number; MAX_PAGE_SIZE?: number; MAX_UPLOAD_BYTES?: number };
  storage?: FileStorage;
}

export type ExpenseRecord = typeof expenses.$inferSelect;

export function clockOf(deps: ExpensesDeps): Clock {
  return deps.clock ?? systemClock;
}

export function pageSizeOf(deps: ExpensesDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

export function maxUploadBytes(deps: ExpensesDeps): number {
  return deps.limits?.MAX_UPLOAD_BYTES ?? env().MAX_UPLOAD_BYTES;
}

/**
 * An expense by id for `permission`, inside the tenant transaction, optionally locked. The role
 * is checked first (no query for one without it); another organisation's expense, an unknown id
 * and one of a property outside the caller's scope are all `NOT_FOUND`.
 */
export async function loadExpense(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  expenseId: string,
  lock?: "update",
): Promise<ExpenseRecord> {
  authorize(ctx, permission);
  if (!UUID.test(expenseId)) throw notFound();
  const query = tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, ctx.orgId)));
  const [expense] = lock ? await query.for(lock) : await query;
  if (!expense) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: expense.propertyId });
  return expense;
}
