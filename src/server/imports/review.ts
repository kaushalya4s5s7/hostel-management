import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { importBatches, importRows } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { getStorage } from "../files";
import type { AuthzCtx } from "../identity/authorize";
import { idField, loadBatch, validation, type ImportDeps } from "./common";

/*
 * Review and cancel (F5.2): a resolution per duplicate row (`skip` or `create`, the default is
 * skip), and cancelling a batch before it commits (its file is deleted; the same file can be
 * uploaded again).
 */

const resolution = z.enum(["skip", "create"], { error: "Choose skip or create." });

export const setRowResolutionsSchema = z.union([
  z.strictObject({
    batchId: idField,
    resolutions: z
      .array(z.strictObject({ rowNumber: z.number().int().min(1), resolution }))
      .min(1)
      .max(1000),
  }),
  z.strictObject({ batchId: idField, all: resolution }),
]);

export interface ReviewedBatch {
  batchId: string;
  skip: number;
  create: number;
}

/**
 * `setRowResolutions` (`import.manage`, AC7): only a `validated` batch (`INVALID_TRANSITION`),
 * only rows whose outcome is `duplicate` (a resolution on any other row is
 * `VALIDATION_FAILED`). `{ all }` resolves every duplicate row. Audited once per call as
 * `import_batch.reviewed`, with the counts.
 */
export async function setRowResolutions(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setRowResolutionsSchema>,
  deps: ImportDeps = {},
): Promise<ReviewedBatch> {
  const input = setRowResolutionsSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: true, lock: "update" });
      if (batch.status !== "validated") {
        throw new AppError("INVALID_TRANSITION", "Duplicates can be reviewed after the dry run.");
      }
      if ("all" in input) {
        await tx
          .update(importRows)
          .set({ resolution: input.all })
          .where(
            and(
              eq(importRows.batchId, batch.id),
              eq(importRows.orgId, ctx.orgId),
              eq(importRows.outcome, "duplicate"),
            ),
          );
      } else {
        const wanted = new Map(input.resolutions.map((r) => [r.rowNumber, r.resolution]));
        const found = await tx
          .select({ rowNumber: importRows.rowNumber })
          .from(importRows)
          .where(
            and(
              eq(importRows.batchId, batch.id),
              eq(importRows.orgId, ctx.orgId),
              eq(importRows.outcome, "duplicate"),
              sql`${importRows.rowNumber} in (${sql.join(
                [...wanted.keys()].map((n) => sql`${n}`),
                sql`, `,
              )})`,
            ),
          );
        if (found.length !== wanted.size) {
          throw validation(
            "resolutions",
            "Only rows marked as possible duplicates take a decision.",
          );
        }
        for (const [rowNumber, value] of wanted) {
          await tx
            .update(importRows)
            .set({ resolution: value })
            .where(and(eq(importRows.batchId, batch.id), eq(importRows.rowNumber, rowNumber)));
        }
      }
      const { rows } = await tx.execute<{ skip: number; create: number }>(sql`
        select count(*) filter (where resolution = 'skip')::int as skip,
               count(*) filter (where resolution = 'create')::int as "create"
          from import_rows where batch_id = ${batch.id}::uuid and outcome = 'duplicate'`);
      const counts = rows[0] ?? { skip: 0, create: 0 };
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "import_batch.reviewed",
        entity: { type: "import_batch", id: batch.id },
        propertyId: batch.propertyId,
        after: { kind: batch.kind, skip: counts.skip, create: counts.create },
      });
      return { batchId: batch.id, ...counts };
    },
    deps.database ?? db(),
  );
}

export const cancelImportSchema = z.strictObject({ batchId: idField });

/**
 * `cancelImport` (`import.manage`): allowed before the commit started; the batch becomes
 * `cancelled` and its file is deleted. A committing, committed, cancelled or half-committed
 * batch is `INVALID_TRANSITION`. Audited `import_batch.cancelled`.
 */
export async function cancelImport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof cancelImportSchema>,
  deps: ImportDeps = {},
): Promise<{ batchId: string }> {
  const input = cancelImportSchema.parse(rawInput);
  const key = await withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: true, lock: "update" });
      if (
        batch.status === "committing" ||
        batch.status === "committed" ||
        batch.status === "cancelled" ||
        batch.commitStartedAt !== null
      ) {
        throw new AppError("INVALID_TRANSITION", "This import can't be cancelled now.");
      }
      await tx
        .update(importBatches)
        .set({ status: "cancelled", storageKey: null })
        .where(eq(importBatches.id, batch.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "import_batch.cancelled",
        entity: { type: "import_batch", id: batch.id },
        propertyId: batch.propertyId,
        after: { kind: batch.kind, from: batch.status },
      });
      return batch.storageKey;
    },
    deps.database ?? db(),
  );
  if (key) await (deps.storage ?? getStorage()).deleteObjects([key]);
  return { batchId: input.batchId };
}
