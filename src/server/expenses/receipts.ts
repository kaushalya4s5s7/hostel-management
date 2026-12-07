import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { documents, expenses } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { getStorage, MAGIC_BYTES, matchesContentType, newStorageKey } from "../files";
import type { PresignedUpload } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { idField, loadExpense, maxUploadBytes, notFound, UUID, type ExpensesDeps } from "./common";

/*
 * An expense's receipt (F11.1, A135): the vendor's proof, a JPEG, PNG, WebP or PDF, one per
 * expense, set once. The two-step upload of ticket photos (the file needs its expense as owner):
 * a `documents` row owned by the expense (`owner_type = 'expense'`, kind `receipt`), then the
 * browser's upload, then a confirm that checks the stored object and attaches it. The residents
 * and maintenance downloads filter their own owner types, so a receipt is served only by the
 * route of this module.
 */

/** Presigned URLs live this long: the redirect is followed at once. */
export const RECEIPT_URL_SECONDS = 60;
const UPLOAD_URL_SECONDS = 15 * 60;
const FILE_NAME_MAX = 120;

export const RECEIPT_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;
const TYPE_MESSAGE = "Upload a JPEG, PNG, WebP or PDF file.";

export const requestExpenseReceiptUploadSchema = z.strictObject({
  expenseId: idField,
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
export const confirmExpenseReceiptUploadSchema = z.strictObject({ documentId: idField });

function cleanFileName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, FILE_NAME_MAX) || "receipt";
}

const isReceiptType = (value: string): value is (typeof RECEIPT_CONTENT_TYPES)[number] =>
  (RECEIPT_CONTENT_TYPES as readonly string[]).includes(value);

/** The limit pages tell the browser (`MAX_UPLOAD_BYTES`). */
export function receiptLimits(): { maxBytes: number } {
  return { maxBytes: env().MAX_UPLOAD_BYTES };
}

export interface ReceiptUpload {
  documentId: string;
  upload: PresignedUpload;
}

const ALREADY = "This expense already has a receipt.";
const VOID = "This expense is void and takes no receipt.";

/**
 * `requestExpenseReceiptUpload` (`expense.manage`, AC11): for an expense in the caller's scope
 * with no receipt that is not void. A type other than JPEG/PNG/WebP/PDF → `FILE_TYPE_NOT_ALLOWED`,
 * a size over `MAX_UPLOAD_BYTES` → `FILE_TOO_LARGE`, both before anything is stored. Creates the
 * document `pending_upload` and returns a presigned POST for exactly its key, type and size.
 */
export async function requestExpenseReceiptUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestExpenseReceiptUploadSchema>,
  deps: ExpensesDeps = {},
): Promise<ReceiptUpload> {
  const input = requestExpenseReceiptUploadSchema.parse(rawInput);
  authorize(ctx, "expense.manage");
  if (!isReceiptType(input.contentType)) {
    throw new AppError("FILE_TYPE_NOT_ALLOWED", TYPE_MESSAGE, { contentType: [TYPE_MESSAGE] });
  }
  const limit = maxUploadBytes(deps);
  if (input.sizeBytes > limit) {
    const message = `That file is too large. The limit is ${Math.floor(limit / 1_048_576)} MB.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const contentType = input.contentType;
  const key = newStorageKey(ctx.orgId);
  const documentId = await withTenant(
    ctx,
    async (tx) => {
      const expense = await loadExpense(tx, ctx, "expense.manage", input.expenseId, "update");
      if (expense.voidedAt !== null) throw new AppError("INVALID_TRANSITION", VOID);
      if (expense.receiptDocumentId !== null) throw new AppError("INVALID_TRANSITION", ALREADY);
      const [row] = await tx
        .insert(documents)
        .values({
          orgId: ctx.orgId,
          ownerType: "expense",
          ownerId: expense.id,
          kind: "receipt",
          storageKey: key,
          fileName: input.fileName,
          contentType,
          sizeBytes: input.sizeBytes,
          uploadedBy: ctx.userId,
        })
        .returning({ id: documents.id });
      return row!.id;
    },
    deps.database ?? db(),
  );
  const upload = await (deps.storage ?? getStorage()).presignUpload({
    key,
    contentType,
    maxBytes: limit,
    expiresInSeconds: UPLOAD_URL_SECONDS,
  });
  return { documentId, upload };
}

/**
 * `confirmExpenseReceiptUpload` (AC11): after the browser's upload, checks that the object exists
 * (`UPLOAD_MISSING`), is within the size limit and that its first bytes match the declared type
 * (`UPLOAD_MISMATCH`), then marks the document `uploaded` and sets the expense's receipt under
 * the expense's row lock, which also re-checks that it is not void and has no receipt yet.
 * Confirming again returns the same result and writes nothing. Audited once as
 * `expense.receipt_attached`.
 */
export async function confirmExpenseReceiptUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmExpenseReceiptUploadSchema>,
  deps: ExpensesDeps = {},
): Promise<{ documentId: string; expenseId: string; status: string }> {
  const { documentId } = confirmExpenseReceiptUploadSchema.parse(rawInput);
  authorize(ctx, "expense.manage");
  if (!UUID.test(documentId)) throw notFound();
  const database = deps.database ?? db();

  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "expense") throw notFound();
      await loadExpense(tx, ctx, "expense.manage", row.ownerId);
      return row;
    },
    database,
  );
  if (doc.status !== "pending_upload") {
    return { documentId: doc.id, expenseId: doc.ownerId, status: doc.status };
  }

  // The storage call is made outside any transaction (it is a network call).
  const head = await (deps.storage ?? getStorage()).readHead(doc.storageKey, MAGIC_BYTES);
  if (!head.exists) {
    throw new AppError("UPLOAD_MISSING", "We didn't receive the file. Please upload it again.");
  }
  if (
    head.sizeBytes < 1 ||
    head.sizeBytes > maxUploadBytes(deps) ||
    !matchesContentType(head.head, doc.contentType)
  ) {
    throw new AppError(
      "UPLOAD_MISMATCH",
      "That file isn't what it says it is. Upload a real JPEG, PNG, WebP or PDF file.",
    );
  }

  return withTenant(
    ctx,
    async (tx) => {
      const expense = await loadExpense(tx, ctx, "expense.manage", doc.ownerId, "update");
      const [current] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, doc.id), eq(documents.orgId, ctx.orgId)));
      // A concurrent confirm won: same receipt, nothing more to record.
      if (current && current.status !== "pending_upload") {
        return { documentId: doc.id, expenseId: expense.id, status: current.status };
      }
      if (expense.voidedAt !== null) throw new AppError("INVALID_TRANSITION", VOID);
      if (expense.receiptDocumentId !== null) throw new AppError("INVALID_TRANSITION", ALREADY);
      await tx
        .update(documents)
        .set({ status: "uploaded", uploadedAt: new Date(), sizeBytes: head.sizeBytes })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.orgId, ctx.orgId),
            eq(documents.status, "pending_upload"),
          ),
        );
      await tx
        .update(expenses)
        .set({ receiptDocumentId: doc.id })
        .where(eq(expenses.id, expense.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "expense.receipt_attached",
        entity: { type: "expense", id: expense.id },
        propertyId: expense.propertyId,
        // Never the file name (N6): the document id, type and size.
        after: { documentId: doc.id, contentType: doc.contentType, sizeBytes: head.sizeBytes },
      });
      return { documentId: doc.id, expenseId: expense.id, status: "uploaded" };
    },
    database,
  );
}

/**
 * The authorised download of an expense receipt (AC11): a presigned GET valid 60 seconds, served
 * as an attachment. Every refusal is `NOT_FOUND`, never `FORBIDDEN`: another organisation's
 * receipt, an unknown id, a pending upload, a document that is not a receipt, a property outside
 * the caller's scope and a role without `report.finance`.
 */
export async function authorizeExpenseReceiptDownload(
  ctx: AuthzCtx,
  documentId: string,
  deps: ExpensesDeps = {},
): Promise<{ url: string }> {
  if (!UUID.test(documentId)) throw notFound();
  try {
    authorize(ctx, "report.finance");
  } catch {
    throw notFound();
  }
  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (
        !row ||
        row.ownerType !== "expense" ||
        row.kind !== "receipt" ||
        row.status === "pending_upload" ||
        row.status === "purged"
      ) {
        throw notFound();
      }
      await loadExpense(tx, ctx, "report.finance", row.ownerId).catch(() => {
        throw notFound();
      });
      return row;
    },
    deps.database ?? db(),
  );
  const url = await (deps.storage ?? getStorage()).presignDownload({
    key: doc.storageKey,
    fileName: doc.fileName,
    contentType: doc.contentType,
    expiresInSeconds: RECEIPT_URL_SECONDS,
  });
  return { url };
}
