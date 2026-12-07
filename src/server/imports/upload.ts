import "server-only";
import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { importBatches, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { getStorage, newStorageKey, type PresignedUpload } from "../files";
import type { AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import { declaredUncompressedBytes } from "./xlsx";
import {
  authorizeImportWrite,
  clockOf,
  idField,
  kindField,
  loadBatch,
  maxBytesOf,
  maxUncompressedOf,
  notFound,
  uniqueViolation,
  UUID,
  type ImportDeps,
} from "./common";

/*
 * Upload and confirm (F5.1, ADR-011, ADR-008). The bytes never pass through the app: the
 * browser posts the file to private storage with a presigned POST, then confirms. Confirm reads
 * the object once (bounded by `IMPORT_MAX_BYTES`), checks it is what it says it is, hashes it and
 * either starts the parse or answers with the earlier batch of the same file.
 */

export const IMPORT_CONTENT_TYPES = {
  csv: ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
} as const;
const XLSX_TYPE = IMPORT_CONTENT_TYPES.xlsx[0];
const FILE_NAME_MAX = 120;
const UPLOAD_URL_SECONDS = 15 * 60;
export const PARSE_JOB = "import.parse";

export const requestImportUploadSchema = z.strictObject({
  kind: kindField,
  propertyId: idField,
  fileName: z
    .string({ error: "Choose a file." })
    .trim()
    .min(1, "Choose a file.")
    .max(255, "Use a shorter file name.")
    .transform((value) => cleanFileName(value)),
  contentType: z.string({ error: "Choose a file." }).trim().max(100),
  sizeBytes: z
    .number({ error: "Choose a file." })
    .int("Choose a file.")
    .min(1, "That file is empty."),
});
export const confirmImportUploadSchema = z.strictObject({ batchId: idField });

function cleanFileName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, FILE_NAME_MAX) || "import";
}

/** `csv` or `xlsx` by extension and declared type together, else null. */
export function fileFormatOf(fileName: string, contentType: string): "csv" | "xlsx" | null {
  const name = fileName.toLowerCase();
  if (name.endsWith(".xlsx") && contentType === XLSX_TYPE) return "xlsx";
  if (
    name.endsWith(".csv") &&
    (IMPORT_CONTENT_TYPES.csv as readonly string[]).includes(contentType)
  ) {
    return "csv";
  }
  return null;
}

export interface ImportUploadTicket {
  batchId: string;
  upload: PresignedUpload;
}

/**
 * `requestImportUpload` (`import.manage` and the kind's own permission): refuses a type other
 * than `.csv` or `.xlsx` (`FILE_TYPE_NOT_ALLOWED`) or a size over `IMPORT_MAX_BYTES`
 * (`FILE_TOO_LARGE`) before anything is stored. Creates the batch `pending_upload` under a
 * storage key that never holds the file name, audited `import_batch.created`, and answers a
 * presigned POST limited to that key, type and size.
 */
export async function requestImportUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestImportUploadSchema>,
  deps: ImportDeps = {},
): Promise<ImportUploadTicket> {
  const input = requestImportUploadSchema.parse(rawInput);
  authorizeImportWrite(ctx, input.kind, input.propertyId);
  const limit = maxBytesOf(deps);
  if (fileFormatOf(input.fileName, input.contentType) === null) {
    const message = "Upload a .csv or .xlsx file.";
    throw new AppError("FILE_TYPE_NOT_ALLOWED", message, { contentType: [message] });
  }
  if (input.sizeBytes > limit) {
    const message = `That file is too large. The limit is ${formatLimit(limit)}.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const key = newStorageKey(ctx.orgId);
  const batchId = await withTenant(
    ctx,
    async (tx) => {
      const [property] = await tx
        .select({ status: properties.status })
        .from(properties)
        .where(and(eq(properties.id, input.propertyId), eq(properties.orgId, ctx.orgId)))
        .for("share");
      if (!property) throw notFound();
      if (property.status === "archived") {
        throw new AppError("INVALID_TRANSITION", "This property is archived and can't be changed.");
      }
      const [row] = await tx
        .insert(importBatches)
        .values({
          orgId: ctx.orgId,
          propertyId: input.propertyId,
          kind: input.kind,
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          storageKey: key,
          createdBy: ctx.userId,
          createdRole: ctx.role,
        })
        .returning({ id: importBatches.id });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "import_batch.created",
        entity: { type: "import_batch", id: row!.id },
        propertyId: input.propertyId,
        after: {
          kind: input.kind,
          fileName: input.fileName,
          sizeBytes: input.sizeBytes,
          propertyId: input.propertyId,
        },
      });
      return row!.id;
    },
    deps.database ?? db(),
  );
  const upload = await (deps.storage ?? getStorage()).presignUpload({
    key,
    contentType: input.contentType,
    maxBytes: limit,
    expiresInSeconds: UPLOAD_URL_SECONDS,
  });
  return { batchId, upload };
}

export function formatLimit(bytes: number): string {
  return bytes >= 1_048_576
    ? `${Math.floor(bytes / 1_048_576)} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}

export interface ConfirmedUpload {
  /** The batch the caller should go on with: the first one of the same file when `existing`. */
  batchId: string;
  existing: boolean;
  /** The parse job to kick after this call; null when nothing was enqueued. */
  jobId: string | null;
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/** Whether the bytes are what the declared format says (spec "Confirm"). */
export function bytesMatchFormat(format: "csv" | "xlsx", bytes: Uint8Array): boolean {
  if (format === "xlsx") return ZIP_MAGIC.every((byte, index) => bytes[index] === byte);
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * `confirmImportUpload` (AC2, AC5): checks that the object exists (`UPLOAD_MISSING`), that an
 * `.xlsx` begins like a zip and a `.csv` is UTF-8 text without NUL bytes (`UPLOAD_MISMATCH`,
 * the object deleted), and (for an `.xlsx`, ticket 02) that it doesn't uncompress to a bomb.
 * Then hashes the file: if a batch of this organisation and kind with that hash exists and was
 * not cancelled, this one is cancelled and the existing batch is returned (`existing: true`);
 * otherwise the batch becomes `uploaded` and a parse job is enqueued. Writes no audit row.
 */
export async function confirmImportUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmImportUploadSchema>,
  deps: ImportDeps = {},
): Promise<ConfirmedUpload> {
  const { batchId } = confirmImportUploadSchema.parse(rawInput);
  const database = deps.database ?? db();
  const batch = await withTenant(
    ctx,
    (tx) => loadBatch(tx, ctx, batchId, { write: true }),
    database,
  );
  if (batch.status !== "pending_upload") {
    return { batchId: batch.id, existing: false, jobId: batch.jobId };
  }
  const storage = deps.storage ?? getStorage();
  const key = batch.storageKey;
  const format = fileFormatOf(batch.fileName, batch.contentType);
  if (!key || !format) throw notFound();

  const limit = maxBytesOf(deps);
  const object = await storage.getObject(key, limit);
  if (!object.exists) {
    throw new AppError("UPLOAD_MISSING", "We didn't receive the file. Please upload it again.");
  }
  if (object.body === null || object.sizeBytes < 1) {
    await storage.deleteObjects([key]);
    const message = `That file is too large. The limit is ${formatLimit(limit)}.`;
    throw new AppError("FILE_TOO_LARGE", message);
  }
  const mismatch = () =>
    new AppError(
      "UPLOAD_MISMATCH",
      format === "xlsx"
        ? "That file isn't an Excel workbook. Upload a real .xlsx file."
        : "That file isn't UTF-8 text. Save it as CSV (UTF-8) and upload it again.",
    );
  if (!bytesMatchFormat(format, object.body)) {
    await storage.deleteObjects([key]);
    throw mismatch();
  }
  if (format === "xlsx") {
    // A zip bomb is refused from its central directory, before anything is inflated.
    let declared: number;
    try {
      declared = declaredUncompressedBytes(object.body);
    } catch {
      declared = Number.POSITIVE_INFINITY;
    }
    if (declared > maxUncompressedOf(deps)) {
      await storage.deleteObjects([key]);
      throw mismatch();
    }
  }
  const sha256 = createHash("sha256").update(object.body).digest("hex");

  const settle = (cancelAs: string | null) =>
    withTenant(
      ctx,
      async (tx): Promise<ConfirmedUpload & { deleteKey: string | null }> => {
        const current = await loadBatch(tx, ctx, batchId, { write: true, lock: "update" });
        if (current.status !== "pending_upload") {
          return { batchId, existing: false, jobId: current.jobId, deleteKey: null };
        }
        const [first] = await tx
          .select({ id: importBatches.id })
          .from(importBatches)
          .where(
            and(
              eq(importBatches.orgId, ctx.orgId),
              eq(importBatches.kind, current.kind),
              eq(importBatches.fileSha256, sha256),
              ne(importBatches.status, "cancelled"),
              ne(importBatches.id, current.id),
            ),
          );
        if (first || cancelAs) {
          await tx
            .update(importBatches)
            .set({ status: "cancelled", storageKey: null })
            .where(eq(importBatches.id, current.id));
          return { batchId: first?.id ?? current.id, existing: true, jobId: null, deleteKey: key };
        }
        const jobId = await enqueue(tx, {
          orgId: ctx.orgId,
          type: PARSE_JOB,
          payload: { batchId: current.id },
          dedupKey: `import:parse:${current.id}`,
          runAfter: clockOf(deps).now(),
          maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
        });
        await tx
          .update(importBatches)
          .set({ status: "uploaded", fileSha256: sha256, sizeBytes: object.sizeBytes, jobId })
          .where(eq(importBatches.id, current.id));
        return { batchId, existing: false, jobId, deleteKey: null };
      },
      database,
    );

  let settled;
  try {
    settled = await settle(null);
  } catch (error) {
    // Two confirms of the same bytes raced: the unique index let one through.
    if (uniqueViolation(error) !== "import_batches_org_kind_hash_key") throw error;
    settled = await settle("race");
  }
  if (settled.deleteKey) await storage.deleteObjects([settled.deleteKey]);
  return { batchId: settled.batchId, existing: settled.existing, jobId: settled.jobId };
}

export { UUID };
