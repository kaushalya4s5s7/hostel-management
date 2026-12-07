import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { residents } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import type { FileStorage } from "../files";

/** What the residents services need besides the request context; `database` is for tests. */
export interface ResidentDeps {
  database?: Database;
  clock?: Clock;
  limits?: {
    PAGE_SIZE?: number;
    MAX_PAGE_SIZE?: number;
    MAX_UPLOAD_BYTES?: number;
    INVITATION_VALID_DAYS?: number;
    BETTER_AUTH_URL?: string;
  };
  /** File storage (documents); tests pass the local backend. */
  storage?: FileStorage;
}

export const NOT_FOUND_MESSAGE = "We couldn't find that.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from a form or URL: checked to be a uuid before it reaches a query. */
export const idField = z.string().max(64);

export function notFound(): AppError {
  return new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
}

/** The unique constraint a database error violated (SQLSTATE 23505), or null. */
export function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" ? (cause.constraint ?? "") : null;
}

export type ResidentRecord = typeof residents.$inferSelect;

/**
 * Staff-side permission check. A resident role holds the ◐ cells of the matrix for its own
 * record only; the staff services (list, create, invite, verify …) are not theirs, so an "own"
 * grant is a plain `FORBIDDEN` here.
 */
export function authorizeStaff(ctx: AuthzCtx, permission: Permission): void {
  if (authorize(ctx, permission) !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}

/**
 * A resident of the caller's organisation for `permission`, inside the tenant transaction.
 * Another organisation's id, an unknown one and one whose preferred property is outside the
 * caller's scope are `NOT_FOUND`; a visible one without the permission is `FORBIDDEN`.
 * `lock` takes the row lock. Staff only (`authorizeStaff` first).
 */
export async function loadResident(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  residentId: string,
  lock?: "share" | "update",
): Promise<ResidentRecord> {
  authorizeStaff(ctx, permission);
  if (!UUID.test(residentId)) throw notFound();
  const query = tx
    .select()
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.orgId, ctx.orgId)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) throw notFound();
  authorize(ctx, permission, { orgId: ctx.orgId, propertyId: row.preferredPropertyId });
  return row;
}

/**
 * Like `loadResident`, but a resident (the ◐ "own" cells) may also pass for their own record:
 * the permission is checked first (no query for a role without it), then ownership decides, so
 * a resident asking for anyone else's id gets `NOT_FOUND`, like an unknown id.
 */
export async function loadResidentOwnOrStaff(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: Permission,
  residentId: string,
  lock?: "share" | "update",
): Promise<ResidentRecord> {
  authorize(ctx, permission);
  if (!UUID.test(residentId)) throw notFound();
  const query = tx
    .select()
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.orgId, ctx.orgId)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) throw notFound();
  authorize(ctx, permission, {
    orgId: ctx.orgId,
    propertyId: row.preferredPropertyId,
    residentUserId: row.userId,
  });
  return row;
}

/** What an audit row keeps of a resident: the fields, never an ID number (N6). */
export function snapshotOf(row: ResidentRecord) {
  return {
    fullName: row.fullName,
    email: row.email,
    phone: row.phoneE164,
    emergencyName: row.emergencyName,
    emergencyPhone: row.emergencyPhoneE164,
    emergencyRelation: row.emergencyRelation,
    idDocType: row.idDocType,
    hasIdLast4: row.idDocLast4 !== null,
    preferredPropertyId: row.preferredPropertyId,
    status: row.status,
    onboardingStatus: row.onboardingStatus,
    verificationStatus: row.verificationStatus,
  };
}

export type { Clock };
