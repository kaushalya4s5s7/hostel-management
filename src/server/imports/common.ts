import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { importBatches, subscriptions } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import type { FileStorage } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import type { JobLimits } from "../jobs/registry";
import { UUID, notFound, uniqueViolation } from "../inventory/common";
import { effectiveStatus, isReadOnlyStatus } from "../subscriptions/status";
import { IMPORT_KINDS, type ImportKind } from "@/lib/imports/fields";

export { UUID, notFound, uniqueViolation };
export { idField } from "../inventory/common";

/**
 * What the import services need besides the request context; `database`, `clock`, `storage` and
 * `limits` are for tests (the app reads the system clock, the env module and `getStorage()`).
 */
export interface ImportDeps {
  database?: Database;
  clock?: Clock;
  storage?: FileStorage;
  limits?: JobLimits & {
    IMPORT_MAX_BYTES?: number;
    IMPORT_MAX_UNCOMPRESSED_BYTES?: number;
    IMPORT_MAX_ROWS?: number;
    IMPORT_CHUNK_ROWS?: number;
    MAX_BEDS_PER_ROOM?: number;
  };
}

export type BatchRecord = typeof importBatches.$inferSelect;
export type BatchStatus = BatchRecord["status"];

export const kindField = z.enum(IMPORT_KINDS, { error: "Choose what you are importing." });

export function clockOf(deps: { clock?: Clock }): Clock {
  return deps.clock ?? { now: () => new Date() };
}

export function maxBytesOf(deps: ImportDeps): number {
  return deps.limits?.IMPORT_MAX_BYTES ?? env().IMPORT_MAX_BYTES;
}
export function maxUncompressedOf(deps: ImportDeps): number {
  return deps.limits?.IMPORT_MAX_UNCOMPRESSED_BYTES ?? env().IMPORT_MAX_UNCOMPRESSED_BYTES;
}
export function maxRowsOf(limits: ImportDeps["limits"]): number {
  return limits?.IMPORT_MAX_ROWS ?? env().IMPORT_MAX_ROWS;
}
export function chunkRowsOf(limits: ImportDeps["limits"]): number {
  return limits?.IMPORT_CHUNK_ROWS ?? env().IMPORT_CHUNK_ROWS;
}

export function validation(field: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", message, { [field]: [message] });
}

/** The permission a kind's form needs, checked on the batch's property (spec "Permissions"). */
export const KIND_PERMISSION: Record<ImportKind, Permission> = {
  inventory: "inventory.manage",
  residents: "resident.manage",
  opening_balances: "billing.invoice",
  occupancy: "allocation.checkin",
};

/**
 * Whether the role may import `kind` at all: owner and admin every kind, an accountant only
 * opening balances (the "balances" qualifier of doc 03 §3.5). Everyone else holds no
 * `import.manage`, so `authorize` has already refused them.
 */
export function roleMayImport(role: AuthzCtx["role"], kind: ImportKind): boolean {
  if (role === "accountant") return kind === "opening_balances";
  return role === "owner" || role === "admin";
}

/**
 * Authorises an import write: `import.manage` on the property, the kind rule and the permission
 * the kind's form needs. A property outside the scope is `NOT_FOUND`; a role without the right
 * is `FORBIDDEN`; a read-only organisation `ORG_READ_ONLY`.
 */
export function authorizeImportWrite(ctx: AuthzCtx, kind: ImportKind, propertyId: string): void {
  // The role first, without the record: a role that holds no `import.manage` (a resident, a
  // warden) is `FORBIDDEN`, never `NOT_FOUND`.
  authorize(ctx, "import.manage");
  if (!UUID.test(propertyId)) throw notFound();
  const resource = { orgId: ctx.orgId, propertyId };
  authorize(ctx, "import.manage", resource);
  if (!roleMayImport(ctx.role, kind)) {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this kind of import.");
  }
  authorize(ctx, KIND_PERMISSION[kind], resource);
}

/**
 * Reads of a batch (list, page, rows, report). `import.manage` is a write permission, so a
 * read-only organisation would refuse its own batch list; a read passes the same checks with the
 * subscription status left out, and a support operator is still refused (not a view permission).
 */
export function authorizeImportRead(
  ctx: AuthzCtx,
  resource?: { orgId: string; propertyId?: string | null },
): void {
  const reading = { ...ctx, subscriptionStatus: undefined };
  authorize(reading, "import.manage");
  if (resource) authorize(reading, "import.manage", resource);
}

/**
 * A batch by id for the caller, inside the tenant transaction, optionally locked. The role is
 * checked first; another organisation's batch, an unknown id and a batch of a property outside
 * the caller's scope are all `NOT_FOUND`. `write` adds the kind rule (and the read-only refusal).
 */
export async function loadBatch(
  tx: Transaction,
  ctx: AuthzCtx,
  batchId: string,
  options: { write: boolean; lock?: "update" },
): Promise<BatchRecord> {
  authorizeImportRead(ctx);
  if (!UUID.test(batchId)) throw notFound();
  const query = tx
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.id, batchId), eq(importBatches.orgId, ctx.orgId)));
  const [row] = options.lock ? await query.for(options.lock) : await query;
  if (!row) throw notFound();
  if (options.write) authorizeImportWrite(ctx, row.kind, row.propertyId);
  else {
    authorizeImportRead(ctx, { orgId: ctx.orgId, propertyId: row.propertyId });
    // A role that may not import this kind has no business with its batches either.
    if (!roleMayImport(ctx.role, row.kind)) throw notFound();
  }
  return row;
}

/** Whether the organisation's subscription refuses writes right now (F17.3). */
export async function organisationReadOnly(
  tx: Transaction,
  orgId: string,
  now: Date,
  graceDays: number,
): Promise<boolean> {
  const [row] = await tx
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId));
  return row ? isReadOnlyStatus(effectiveStatus(row, now, graceDays).status) : false;
}

/** The statuses in which a job of the batch is still working. */
export const WORKING_STATUSES: readonly BatchStatus[] = [
  "uploaded",
  "parsing",
  "validating",
  "committing",
];

export type RowError = {
  field: string | null;
  code: string;
  message: string;
  /** Possible duplicates among existing records. */
  candidates?: { id: string; fullName: string; maskedPhone: string; status: string }[];
  /** Possible duplicate of an earlier row of the same file. */
  earlierRow?: number;
};

export type DryRunCounts = {
  rows: number;
  valid: number;
  invalid: number;
  duplicate: number;
  exists: number;
};
