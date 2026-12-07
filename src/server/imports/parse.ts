import "server-only";
import { eq } from "drizzle-orm";
import { importBatches, importRows } from "../db/schema";
import { getStorage } from "../files";
import type { JobHandler } from "../jobs/registry";
import { isExampleRow, isIdNumberHeader, maskIdNumber, proposeMapping } from "@/lib/imports/fields";
import { chunkRowsOf, maxBytesOf, maxRowsOf } from "./common";
import { fileFormatOf } from "./upload";
import { readSheet } from "./read-file";
import { SheetError } from "./sheet";

/**
 * The job `import.parse` (F5.1 "Parse"): reads the stored file, refuses more than
 * `IMPORT_MAX_ROWS` data rows (`TOO_MANY_ROWS`, nothing kept), stages one import row per data row
 * (an ID number column only as its last 4 characters, at once), proposes a mapping and turns the
 * batch `parsed`. Rows are inserted `IMPORT_CHUNK_ROWS` at a time. A file that cannot be read
 * ends the batch `failed` with a code; parse writes no audit row.
 */
export const handleImportParse: JobHandler = async (tx, job, context) => {
  const batchId = String(job.payload.batchId ?? "");
  const [batch] = await tx
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .for("update");
  if (!batch || (batch.status !== "uploaded" && batch.status !== "parsing")) return { done: true };

  const fail = async (code: string) => {
    await tx
      .update(importBatches)
      .set({ status: "failed", lastError: code })
      .where(eq(importBatches.id, batch.id));
    return { done: true };
  };

  const storage = context.services.storage ?? getStorage();
  const format = fileFormatOf(batch.fileName, batch.contentType);
  if (!batch.storageKey || !format) return fail("UPLOAD_MISSING");
  const object = await storage.getObject(
    batch.storageKey,
    maxBytesOf({ limits: context.services.limits }),
  );
  if (!object.exists || object.body === null) return fail("UPLOAD_MISSING");

  let sheet;
  try {
    sheet = await readSheet(format, object.body);
  } catch (error) {
    if (error instanceof SheetError) return fail(error.code);
    throw error;
  }
  // The template's example row, returned unchanged, is not data.
  sheet.rows = sheet.rows.filter((row) => !isExampleRow(batch.kind, sheet.headers, row.cells));
  if (sheet.rows.length > maxRowsOf(context.services.limits)) return fail("TOO_MANY_ROWS");

  const masked = sheet.headers.map((header) => isIdNumberHeader(header));
  const chunk = chunkRowsOf(context.services.limits);
  for (let start = 0; start < sheet.rows.length; start += chunk) {
    const slice = sheet.rows.slice(start, start + chunk);
    await tx.insert(importRows).values(
      slice.map((row) => ({
        orgId: batch.orgId,
        batchId: batch.id,
        rowNumber: row.rowNumber,
        data: Object.fromEntries(
          sheet.headers.map((header, column) => [
            header,
            masked[column] ? maskIdNumber(row.cells[column]!) : row.cells[column]!,
          ]),
        ),
      })),
    );
  }
  await tx
    .update(importBatches)
    .set({
      status: "parsed",
      headers: sheet.headers,
      mapping: proposeMapping(batch.kind, sheet.headers),
      rowCount: sheet.rows.length,
      lastError: null,
    })
    .where(eq(importBatches.id, batch.id));
  return { done: true };
};
