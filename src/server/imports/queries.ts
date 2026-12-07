import "server-only";
import { and, asc, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { z } from "zod";
import { IMPORT_OUTCOME_VALUES, importBatches, importRows, properties, user } from "../db/schema";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import type { AuthzCtx } from "../identity/authorize";
import { fieldsOf, IMPORT_KINDS, type FieldSpec, type ImportKind } from "@/lib/imports/fields";
import {
  authorizeImportRead,
  idField,
  loadBatch,
  roleMayImport,
  type BatchRecord,
  type ImportDeps,
  type RowError,
} from "./common";

/*
 * Reads of the import feature (spec "Screens"). `import.manage` is a write permission, so a
 * read goes through `authorizeImportRead` (the lists still work in a read-only organisation,
 * F17.3). An accountant sees only the batches of kinds they may import.
 */

function pageSizeOf(deps: ImportDeps): number {
  return Math.min(
    (deps.limits as { PAGE_SIZE?: number } | undefined)?.PAGE_SIZE ?? env().PAGE_SIZE,
    (deps.limits as { MAX_PAGE_SIZE?: number } | undefined)?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE,
  );
}

/** The kinds a role may import (an accountant: opening balances only). */
export function kindsOfRole(role: AuthzCtx["role"]): ImportKind[] {
  return IMPORT_KINDS.filter((kind) => roleMayImport(role, kind));
}

export const listImportsSchema = z.strictObject({
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface BatchSummary {
  id: string;
  kind: ImportKind;
  propertyId: string;
  propertyName: string;
  fileName: string;
  status: BatchRecord["status"];
  rowCount: number;
  counts: Record<string, number> | null;
  createdByName: string;
  createdAt: Date;
}

export interface BatchPage {
  batches: BatchSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** `listImports` (`import.manage`): batches newest first, 20 per page. */
export async function listImports(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listImportsSchema> = {},
  deps: ImportDeps = {},
): Promise<BatchPage> {
  const input = listImportsSchema.parse(rawInput);
  authorizeImportRead(ctx);
  const page = input.page ?? 1;
  const pageSize = pageSizeOf(deps);
  const scope = ctx.propertyScope;
  const kinds = kindsOfRole(ctx.role);
  if ((scope !== "all" && scope.length === 0) || kinds.length === 0) {
    return { batches: [], total: 0, page, pageSize };
  }
  const where: (SQL | undefined)[] = [
    eq(importBatches.orgId, ctx.orgId),
    inArray(importBatches.kind, kinds),
    scope === "all" ? undefined : inArray(importBatches.propertyId, [...scope]),
  ];
  return withTenant(
    ctx,
    async (tx) => {
      const [{ n } = { n: 0 }] = await tx
        .select({ n: count() })
        .from(importBatches)
        .where(and(...where));
      const rows = await tx
        .select({
          id: importBatches.id,
          kind: importBatches.kind,
          propertyId: importBatches.propertyId,
          propertyName: properties.name,
          fileName: importBatches.fileName,
          status: importBatches.status,
          rowCount: importBatches.rowCount,
          counts: importBatches.counts,
          createdByName: user.name,
          createdAt: importBatches.createdAt,
        })
        .from(importBatches)
        .innerJoin(
          properties,
          and(
            eq(properties.id, importBatches.propertyId),
            eq(properties.orgId, importBatches.orgId),
          ),
        )
        .innerJoin(user, eq(user.id, importBatches.createdBy))
        .where(and(...where))
        .orderBy(desc(importBatches.createdAt), desc(importBatches.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        batches: rows.map((row) => ({
          ...row,
          counts: row.counts as Record<string, number> | null,
        })),
        total: n,
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export interface BatchView {
  id: string;
  kind: ImportKind;
  propertyId: string;
  propertyName: string;
  fileName: string;
  status: BatchRecord["status"];
  headers: string[];
  mapping: Record<string, string>;
  fields: readonly FieldSpec[];
  rowCount: number;
  counts: Record<string, number | string | boolean> | null;
  cutoverDate: string | null;
  source: string | null;
  note: string | null;
  controlCount: number | null;
  controlTotalPaise: number | null;
  lastError: string | null;
  createdByName: string;
  createdAt: Date;
  committedAt: Date | null;
  /** Whether the caller may change the batch (false in a read-only organisation). */
  canWrite: boolean;
}

export const importDetailSchema = z.strictObject({ batchId: idField });

/** `getImport` (`import.manage`): one batch for its page; another organisation's is `NOT_FOUND`. */
export async function getImport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof importDetailSchema>,
  deps: ImportDeps = {},
): Promise<BatchView> {
  const input = importDetailSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: false });
      const [info] = await tx
        .select({ propertyName: properties.name, createdByName: user.name })
        .from(importBatches)
        .innerJoin(
          properties,
          and(
            eq(properties.id, importBatches.propertyId),
            eq(properties.orgId, importBatches.orgId),
          ),
        )
        .innerJoin(user, eq(user.id, importBatches.createdBy))
        .where(eq(importBatches.id, batch.id));
      return {
        id: batch.id,
        kind: batch.kind,
        propertyId: batch.propertyId,
        propertyName: info?.propertyName ?? "",
        fileName: batch.fileName,
        status: batch.status,
        headers: (batch.headers ?? []) as string[],
        mapping: (batch.mapping ?? {}) as Record<string, string>,
        fields: fieldsOf(batch.kind),
        rowCount: batch.rowCount,
        counts: batch.counts as BatchView["counts"],
        cutoverDate: batch.cutoverDate,
        source: batch.source,
        note: batch.note,
        controlCount: batch.controlCount,
        controlTotalPaise: batch.controlTotalPaise,
        lastError: batch.lastError,
        createdByName: info?.createdByName ?? "",
        createdAt: batch.createdAt,
        committedAt: batch.committedAt,
        canWrite: ctx.subscriptionStatus !== "read_only" && ctx.subscriptionStatus !== "closed",
      };
    },
    deps.database ?? db(),
  );
}

export const listImportRowsSchema = z.strictObject({
  batchId: idField,
  outcome: z.enum(IMPORT_OUTCOME_VALUES, { error: "Pick an outcome from the list." }).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface ImportRowView {
  rowNumber: number;
  outcome: (typeof IMPORT_OUTCOME_VALUES)[number];
  errors: RowError[];
  resolution: "skip" | "create" | null;
  targetId: string | null;
  /** The cells by header (an ID number only as its last 4 characters). */
  data: Record<string, string>;
}

export interface ImportRowPage {
  rows: ImportRowView[];
  total: number;
  page: number;
  pageSize: number;
}

/** `listImportRows` (`import.manage`): the rows of a batch, optionally of one outcome. */
export async function listImportRows(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listImportRowsSchema>,
  deps: ImportDeps = {},
): Promise<ImportRowPage> {
  const input = listImportRowsSchema.parse(rawInput);
  const page = input.page ?? 1;
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: false });
      const where = and(
        eq(importRows.batchId, batch.id),
        eq(importRows.orgId, ctx.orgId),
        input.outcome ? eq(importRows.outcome, input.outcome) : undefined,
      );
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(importRows).where(where);
      const rows = await tx
        .select({
          rowNumber: importRows.rowNumber,
          outcome: importRows.outcome,
          errors: importRows.errors,
          resolution: importRows.resolution,
          targetId: importRows.targetId,
          data: importRows.data,
        })
        .from(importRows)
        .where(where)
        .orderBy(asc(importRows.rowNumber))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        rows: rows.map((row) => ({
          ...row,
          errors: row.errors as RowError[],
          data: row.data as Record<string, string>,
        })),
        total: n,
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export interface ImportProperty {
  id: string;
  name: string;
}

/** The properties a person may import into: their scope, not archived. */
export async function listImportProperties(
  ctx: AuthzCtx,
  deps: ImportDeps = {},
): Promise<ImportProperty[]> {
  authorizeImportRead(ctx);
  const scope = ctx.propertyScope;
  if (scope !== "all" && scope.length === 0) return [];
  return withTenant(
    ctx,
    (tx) =>
      tx
        .select({ id: properties.id, name: properties.name })
        .from(properties)
        .where(
          and(
            eq(properties.orgId, ctx.orgId),
            eq(properties.status, "active"),
            scope === "all" ? undefined : inArray(properties.id, [...scope]),
          ),
        )
        .orderBy(asc(properties.name), asc(properties.id)),
    deps.database ?? db(),
  );
}
