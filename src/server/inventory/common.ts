import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { beds, properties } from "../db/schema";
import type { Clock } from "../adapters/clock";
import { env, type Env } from "../env";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";

/** What the inventory services need besides the request context; `database` is for tests. */
export interface InventoryDeps {
  database?: Database;
  /** The only source of "now" (rate dates in the property's time zone). */
  clock?: Clock;
  limits?: Pick<Env, "MAX_BEDS_PER_ROOM">;
}

/** Most beds in a room (`MAX_BEDS_PER_ROOM`); tests inject it, the app reads the env module. */
export function maxBedsPerRoom(deps: InventoryDeps): number {
  return (deps.limits ?? env()).MAX_BEDS_PER_ROOM;
}

export const NOT_FOUND_MESSAGE = "We couldn't find that.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REASON_MAX = 500;

/** An id from a form or URL: the string is checked to be a uuid before it reaches a query. */
export const idField = z.string().max(64);

export const reasonField = z
  .string({ error: "Give a reason." })
  .trim()
  .min(1, "Give a reason.")
  .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`);

export function notFound(): AppError {
  return new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
}

/**
 * The name of the unique constraint a database error violated (SQLSTATE 23505), or null. The
 * constraint decides who wins a race, never a pre-check (spec "Concurrency"); services map the
 * name to the specific error code, outside the transaction that failed.
 */
export function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" ? (cause.constraint ?? "") : null;
}

export type PropertyRecord = typeof properties.$inferSelect;

/**
 * Authorises `permission` on a property of the caller's scope and loads it inside the tenant
 * transaction. A property outside the caller's scope, of another organisation, or that doesn't
 * exist is `NOT_FOUND` (RLS and `org_id` both say so); a visible one without the permission is
 * `FORBIDDEN`. The permission check runs first (before any query) through `authorize`.
 */
export async function loadProperty(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  propertyId: string,
  lock?: "share" | "update",
): Promise<PropertyRecord> {
  if (!UUID.test(propertyId)) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId });
  const query = tx
    .select()
    .from(properties)
    .where(and(eq(properties.id, propertyId), eq(properties.orgId, ctx.orgId)));
  const [property] = lock ? await query.for(lock) : await query;
  if (!property) throw notFound();
  return property;
}

/**
 * The guard of every inventory write (AC5): loads the property for the permission, **locks it
 * against a concurrent archive** (`FOR SHARE`; `archiveProperty` takes `FOR UPDATE`, so a write
 * and an archive never interleave) and refuses an archived property with `INVALID_TRANSITION`.
 * A caller that updates the property row itself passes `"update"` (two sharers upgrading to
 * update would deadlock). Returns the property (its time zone is what rate dates need).
 */
export async function assertPropertyWritable(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  propertyId: string,
  lock: "share" | "update" = "share",
): Promise<PropertyRecord> {
  const property = await loadProperty(tx, ctx, permission, propertyId, lock);
  if (property.status === "archived") {
    throw new AppError("INVALID_TRANSITION", "This property is archived and can't be changed.");
  }
  return property;
}

/**
 * The permission check for a property id before a transaction starts, so a forbidden or
 * out-of-scope call never opens one (the load re-checks inside).
 */
export function authorizeProperty(ctx: AuthzCtx, permission: Permission, propertyId: string): void {
  if (!UUID.test(propertyId)) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId });
}

export type BedRecord = typeof beds.$inferSelect;

/**
 * A bed by id for `permission`, inside the tenant transaction. The role is checked first (a role
 * without the permission never reaches the database); a bed of another organisation or of a
 * property outside the caller's scope is `NOT_FOUND`. `lock: "update"` takes the bed row lock.
 */
export async function loadBed(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  bedId: string,
  lock?: "update",
): Promise<BedRecord> {
  authorize(ctx, permission);
  if (!UUID.test(bedId)) throw notFound();
  const query = tx
    .select()
    .from(beds)
    .where(and(eq(beds.id, bedId), eq(beds.orgId, ctx.orgId)));
  const [bed] = lock ? await query.for(lock) : await query;
  if (!bed) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: bed.propertyId });
  return bed;
}
