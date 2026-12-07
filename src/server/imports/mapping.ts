import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { importBatches, importRows } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { fieldsOf, isIdNumberHeader } from "@/lib/imports/fields";
import { idField, loadBatch, validation, type ImportDeps } from "./common";
import { checkBatchSettings } from "./settings";

/*
 * Mapping (F5.1 "Mapping"): each file header to a field of the kind, or to nothing. Every
 * required field is mapped once and no field twice, else `VALIDATION_FAILED` naming them.
 * Setting a mapping on a validated batch clears its dry-run results (back to `mapped`).
 */

export const setImportMappingSchema = z.strictObject({
  batchId: idField,
  /** Header → field key; a header mapped to "" (or left out) is not imported. */
  mapping: z.record(z.string().max(200), z.string().max(60)),
  // Opening balances (ticket 04): the cutover date, where the figures come from, and a note.
  cutoverDate: z.string().max(10).optional(),
  source: z.string().max(200).optional(),
  note: z.string().max(1000).optional(),
});

export interface MappedBatch {
  batchId: string;
  status: "mapped";
}

/**
 * `setImportMapping` (`import.manage`, AC3): audited `import_batch.mapped`. Allowed from
 * `parsed`, `mapped` and `validated`, else `INVALID_TRANSITION`.
 */
export async function setImportMapping(
  ctx: AuthzCtx,
  rawInput: z.input<typeof setImportMappingSchema>,
  deps: ImportDeps = {},
): Promise<MappedBatch> {
  const input = setImportMappingSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: true, lock: "update" });
      if (batch.status !== "parsed" && batch.status !== "mapped" && batch.status !== "validated") {
        throw new AppError("INVALID_TRANSITION", "This import can't be mapped now.");
      }
      const headers = (batch.headers ?? []) as string[];
      const fields = fieldsOf(batch.kind);
      const keys = new Set(fields.map((field) => field.key));

      const mapping: Record<string, string> = {};
      const used = new Map<string, string>();
      const duplicated = new Set<string>();
      for (const [header, key] of Object.entries(input.mapping)) {
        if (key === "") continue;
        if (!headers.includes(header))
          throw validation("mapping", "That column isn't in the file.");
        if (!keys.has(key)) throw validation("mapping", "Choose a field from the list.");
        if (used.has(key)) duplicated.add(key);
        used.set(key, header);
        mapping[header] = key;
      }
      const label = (key: string) => fields.find((field) => field.key === key)?.header ?? key;
      if (duplicated.size > 0) {
        throw validation(
          "mapping",
          `Each field can be mapped once: ${[...duplicated].map(label).join(", ")}.`,
        );
      }
      const missing = fields.filter((field) => field.required && !used.has(field.key));
      if (missing.length > 0) {
        throw validation(
          "mapping",
          `Map every required field: ${missing.map((field) => field.header).join(", ")}.`,
        );
      }
      const settings = checkBatchSettings(batch.kind, input);

      // An ID number column that was not recognised at parse is masked now, before it is used.
      const idHeader = used.get("idNumber");
      if (idHeader && !isIdNumberHeader(idHeader)) {
        await maskColumn(tx, batch.id, idHeader);
      }
      if (batch.status === "validated") {
        await tx
          .update(importRows)
          .set({ outcome: "pending", errors: [], norm: null, resolution: null })
          .where(and(eq(importRows.batchId, batch.id), eq(importRows.orgId, ctx.orgId)));
      }
      await tx
        .update(importBatches)
        .set({
          status: "mapped",
          mapping,
          counts: null,
          controlCount: null,
          controlTotalPaise: null,
          lastError: null,
          ...settings,
        })
        .where(eq(importBatches.id, batch.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "import_batch.mapped",
        entity: { type: "import_batch", id: batch.id },
        propertyId: batch.propertyId,
        after: { kind: batch.kind, mapped: Object.keys(mapping).length, ...settings },
      });
      return { batchId: batch.id, status: "mapped" as const };
    },
    deps.database ?? db(),
  );
}

/** Rewrites one column of every staged row to its masked form (idempotent). */
async function maskColumn(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  batchId: string,
  header: string,
): Promise<void> {
  await tx.execute(sql`
    update import_rows
       set data = jsonb_set(data, array[${header}]::text[], to_jsonb(
         case
           when data->>${header} like 'AADHAAR:%' then data->>${header}
           when regexp_replace(data->>${header}, '[\\s-]', '', 'g') ~ '^[0-9]{12}$'
             then 'AADHAAR:' || upper(right(regexp_replace(data->>${header}, '\\s+', '', 'g'), 4))
           else upper(right(regexp_replace(data->>${header}, '\\s+', '', 'g'), 4))
         end))
     where batch_id = ${batchId}::uuid and coalesce(data->>${header}, '') <> ''`);
}
