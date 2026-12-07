import "server-only";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { CSV_BOM, csvRow } from "@/lib/csv";
import { db } from "../db/client";
import { importRows } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { idField, loadBatch, notFound, type ImportDeps, type RowError } from "./common";

export const importReportSchema = z.strictObject({ batchId: idField });

export interface ImportReport {
  bytes: Uint8Array;
  fileName: string;
}

/**
 * `importReport` (`import.manage` on the batch's property, F5.2): a CSV (UTF-8 with a BOM, RFC
 * 4180) of every row: its number, outcome, resolution, the record it created, its errors, then
 * the mapped values. A cell that could be read as a formula is prefixed with `'` (ADR-016).
 * Available from `validated` on; before that, and for every refusal, `NOT_FOUND`. It is a read:
 * it works in a read-only organisation.
 */
export async function importReport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof importReportSchema>,
  deps: ImportDeps = {},
): Promise<ImportReport> {
  const { batchId } = importReportSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, batchId, { write: false });
      if (!["validated", "committing", "committed", "failed"].includes(batch.status)) {
        throw notFound();
      }
      const mapping = (batch.mapping ?? {}) as Record<string, string>;
      const headers = ((batch.headers ?? []) as string[]).filter((header) => header in mapping);
      const rows = await tx
        .select({
          rowNumber: importRows.rowNumber,
          outcome: importRows.outcome,
          resolution: importRows.resolution,
          targetId: importRows.targetId,
          errors: importRows.errors,
          data: importRows.data,
        })
        .from(importRows)
        .where(eq(importRows.batchId, batch.id))
        .orderBy(asc(importRows.rowNumber));
      const lines = [
        csvRow(["Row", "Outcome", "Decision", "Record id", "Error codes", "Errors", ...headers]),
        ...rows.map((row) => {
          const errors = row.errors as RowError[];
          const data = row.data as Record<string, string>;
          return csvRow([
            row.rowNumber,
            row.outcome,
            row.resolution ?? "",
            row.targetId ?? "",
            errors.map((e) => e.code).join("; "),
            errors.map((e) => e.message).join("; "),
            ...headers.map((header) => data[header] ?? ""),
          ]);
        }),
      ];
      return {
        bytes: new TextEncoder().encode(CSV_BOM + lines.join("")),
        fileName: `import-report-${batch.id}.csv`,
      };
    },
    deps.database ?? db(),
  );
}
