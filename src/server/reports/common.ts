import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { inList } from "../db/in-list";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import type { Permission } from "../identity/permissions";
import { notFound, UUID } from "../inventory/common";

/*
 * Shared parts of the reports module (dashboard-and-reports): the deps, the property filter, the
 * properties a report counts and the "today" of each property. Reads only; nothing here writes.
 */

/** What the report services need besides the request context; `database` and `clock` are for tests. */
export interface ReportsDeps {
  database?: Database;
  /** The only source of "now": the as-of instant and every property's "today". */
  clock?: Clock;
  /** For tests: runs after each metric of the command centre is read (to write between reads). */
  afterMetric?: (name: string) => Promise<void>;
  limits?: { PAGE_SIZE: number; MAX_PAGE_SIZE: number; DASHBOARD_WINDOW_DAYS?: number };
}

export function clockOf(deps: ReportsDeps): Clock {
  return deps.clock ?? systemClock;
}

export function pageSizeOf(deps: ReportsDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

/** The arrivals window in days when no filter says otherwise (`DASHBOARD_WINDOW_DAYS`). */
export function windowDaysOf(deps: ReportsDeps, filter?: number): number {
  return filter ?? deps.limits?.DASHBOARD_WINDOW_DAYS ?? env().DASHBOARD_WINDOW_DAYS;
}

/** The optional property filter every report takes: an id, checked to be a uuid. */
export const propertyIdField = z.uuid({ error: "Pick a property from the list." }).optional();

/** The page number of a list (beyond the end → an empty page). */
export const pageField = z.number().int().min(1).max(100_000).optional();

/** A report's filters: the property filter and a page, plus the report's own. Unknown keys fail. */
export function filtersSchema<T extends z.ZodRawShape>(extra: T) {
  return z.strictObject({ propertyId: propertyIdField, page: pageField, ...extra });
}

/** One property a report counts: active and in the caller's scope. */
export interface ScopedProperty {
  id: string;
  name: string;
  code: string;
  timezone: string;
}

/**
 * Whether the caller holds every permission (no record): `false` for a role that lacks one,
 * so the command centre can leave a metric out instead of failing.
 */
export function holdsAll(ctx: AuthzCtx, permissions: readonly Permission[]): boolean {
  return permissions.every((permission) => {
    try {
      authorize(ctx, permission);
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "FORBIDDEN") return false;
      throw error;
    }
  });
}

/** Authorises every permission, in order: the first the role lacks is `FORBIDDEN`. */
export function requireAll(ctx: AuthzCtx, permissions: readonly Permission[]): void {
  for (const permission of permissions) authorize(ctx, permission);
}

/**
 * The active properties a report counts (spec "Time and scope"): in the caller's property scope,
 * all of them or only `propertyId`. A property of another organisation, one outside the scope or
 * an unknown id is `NOT_FOUND`; an archived one in scope counts as no property (empty reports).
 */
export async function scopedActiveProperties(
  tx: Transaction,
  ctx: AuthzCtx,
  propertyId?: string,
): Promise<ScopedProperty[]> {
  if (propertyId !== undefined) {
    if (!UUID.test(propertyId)) throw notFound();
    authorize(ctx, "report.operations", { orgId: ctx.orgId, propertyId });
  }
  const scope =
    ctx.propertyScope === "all" ? sql`true` : inList(sql`p.id::text`, ctx.propertyScope);
  const { rows } = await tx.execute<{
    id: string;
    name: string;
    code: string;
    timezone: string;
    status: string;
  }>(sql`
    select p.id, p.name, p.code, p.timezone, p.status
      from properties p
     where p.org_id = ${ctx.orgId} and ${scope}
       and ${propertyId === undefined ? sql`true` : sql`p.id = ${propertyId}`}
     order by p.code, p.id`);
  if (propertyId !== undefined && rows.length === 0) throw notFound();
  return rows
    .filter((row) => row.status === "active")
    .map(({ id, name, code, timezone }) => ({ id, name, code, timezone }));
}

/** `column in (the ids of the counted properties)`. */
export function inProperties(column: SQL, properties: readonly ScopedProperty[]): SQL {
  return inList(
    sql`${column}::text`,
    properties.map((property) => property.id),
  );
}

/**
 * The calendar date of the as-of instant in a property's time zone, as SQL (`tz` is the
 * properties' `timezone` column): "today" of each property (ADR-018).
 */
export function todayIn(now: Date, tz: SQL): SQL {
  return sql`((${now.toISOString()}::timestamptz) at time zone ${tz})::date`;
}

/** What a list returns: one page of rows with the total the metric counted. */
export interface ReportPage<Row> {
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
  /** The instant the list was computed at (ISO). */
  asOf: string;
}

/** The offset of a page. */
export function offsetOf(page: number | undefined, pageSize: number): number {
  return ((page ?? 1) - 1) * pageSize;
}

/** Rows of a raw query, always an array. */
export async function rowsOf<T extends Record<string, unknown>>(
  tx: Transaction,
  query: SQL,
): Promise<T[]> {
  return (await tx.execute<T>(query)).rows as T[];
}

export async function countOf(tx: Transaction, query: SQL): Promise<number> {
  const rows = await rowsOf<{ n: string }>(tx, query);
  return Number(rows[0]?.n ?? 0);
}
