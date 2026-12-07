import "server-only";
import { and, count, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { DOCUMENT_CONTENT_TYPE_VALUES } from "../db/schema";
import { EDITABLE_STATUSES, MAX_EVIDENCE_FILES, RESIDENT_VISIBLE_STATUSES } from "@/lib/settlement";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { documents, residents, settlements } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { getStorage, MAGIC_BYTES, matchesContentType, newStorageKey } from "../files";
import type { PresignedUpload } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { forbidden, idField, notFound, UUID, type SettlementDeps } from "./common";

/*
 * Settlement evidence (F10.2, D14): photos and PDFs attached to a deduction, stored as documents
 * owned by the settlement (`owner_type = 'settlement'`, kind `evidence`), following the ticket
 * photo flow (ADR-011). At most 20 per settlement; never deleted.
 */

export const EVIDENCE_URL_SECONDS = 60;
const UPLOAD_URL_SECONDS = 15 * 60;
const FILE_NAME_MAX = 120;
const TYPE_MESSAGE = "Upload a JPEG, PNG, WebP or PDF file.";

export const requestSettlementEvidenceUploadSchema = z.strictObject({
  settlementId: idField,
  fileName: z
    .string({ error: "Choose a file." })
    .trim()
    .min(1, "Choose a file.")
    .max(255, "Use a shorter file name.")
    .transform((value) => {
      const base = value.split(/[\\/]/).pop() ?? value;
      return (
        base
          .replace(/[\u0000-\u001f\u007f]/g, "")
          .trim()
          .slice(0, FILE_NAME_MAX) || "file"
      );
    }),
  contentType: z.string({ error: "Choose a file." }).trim().max(100),
  sizeBytes: z
    .number({ error: "Choose a file." })
    .int("Choose a file.")
    .min(1, "That file is empty."),
});
export const confirmSettlementEvidenceUploadSchema = z.strictObject({ documentId: idField });

function maxUploadBytes(deps: SettlementDeps): number {
  return deps.limits?.MAX_UPLOAD_BYTES ?? env().MAX_UPLOAD_BYTES;
}

function tooMany(): AppError {
  const message = `A settlement can have at most ${MAX_EVIDENCE_FILES} evidence files.`;
  return new AppError("TOO_MANY_FILES", message, { file: [message] });
}

async function uploadedFiles(tx: Transaction, orgId: string, settlementId: string) {
  const [row] = await tx
    .select({ n: count() })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.ownerType, "settlement"),
        eq(documents.ownerId, settlementId),
        ne(documents.status, "pending_upload"),
      ),
    );
  return row?.n ?? 0;
}

/** The settlement as staff may change it: in scope, and still editable. */
async function editableSettlement(
  tx: Transaction,
  ctx: AuthzCtx,
  settlementId: string,
  lock: boolean,
) {
  if (!UUID.test(settlementId)) throw notFound();
  const query = tx
    .select()
    .from(settlements)
    .where(and(eq(settlements.id, settlementId), eq(settlements.orgId, ctx.orgId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw notFound();
  authorize(ctx, "checkout.manage", { orgId: ctx.orgId, propertyId: row.propertyId });
  if (!EDITABLE_STATUSES.includes(row.status)) {
    throw new AppError(
      "INVALID_TRANSITION",
      "This settlement was submitted. Ask for it to be returned before adding files.",
    );
  }
  return row;
}

export interface EvidenceUpload {
  documentId: string;
  upload: PresignedUpload;
}

/**
 * `requestSettlementEvidenceUpload` (`checkout.manage`, staff only, AC9): refuses a type other
 * than JPEG/PNG/WebP/PDF (`FILE_TYPE_NOT_ALLOWED`), a size over `MAX_UPLOAD_BYTES`
 * (`FILE_TOO_LARGE`) and a 21st file (`TOO_MANY_FILES`) before anything is stored.
 */
export async function requestSettlementEvidenceUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestSettlementEvidenceUploadSchema>,
  deps: SettlementDeps = {},
): Promise<EvidenceUpload> {
  const input = requestSettlementEvidenceUploadSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "all") throw forbidden();
  if (!(DOCUMENT_CONTENT_TYPE_VALUES as readonly string[]).includes(input.contentType)) {
    throw new AppError("FILE_TYPE_NOT_ALLOWED", TYPE_MESSAGE, { contentType: [TYPE_MESSAGE] });
  }
  const limit = maxUploadBytes(deps);
  if (input.sizeBytes > limit) {
    const message = `That file is too large. The limit is ${Math.floor(limit / 1_048_576)} MB.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const key = newStorageKey(ctx.orgId);
  const documentId = await withTenant(
    ctx,
    async (tx) => {
      const settlement = await editableSettlement(tx, ctx, input.settlementId, true);
      if ((await uploadedFiles(tx, ctx.orgId, settlement.id)) >= MAX_EVIDENCE_FILES) {
        throw tooMany();
      }
      const [row] = await tx
        .insert(documents)
        .values({
          orgId: ctx.orgId,
          ownerType: "settlement",
          ownerId: settlement.id,
          kind: "evidence",
          storageKey: key,
          fileName: input.fileName,
          contentType: input.contentType as (typeof DOCUMENT_CONTENT_TYPE_VALUES)[number],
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
    contentType: input.contentType,
    maxBytes: limit,
    expiresInSeconds: UPLOAD_URL_SECONDS,
  });
  return { documentId, upload };
}

/**
 * `confirmSettlementEvidenceUpload` (AC9): after the browser's upload, checks the object exists
 * (`UPLOAD_MISSING`), is within the limit and that its first bytes match the declared type
 * (`UPLOAD_MISMATCH`), then marks the document `uploaded` under the settlement's row lock, which
 * re-checks the file limit. Confirming again is a no-op. Audited as `settlement.evidence_added`.
 */
export async function confirmSettlementEvidenceUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmSettlementEvidenceUploadSchema>,
  deps: SettlementDeps = {},
): Promise<{ documentId: string; status: string }> {
  const { documentId } = confirmSettlementEvidenceUploadSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "all") throw forbidden();
  if (!UUID.test(documentId)) throw notFound();
  const database = deps.database ?? db();
  const clock = deps.clock ?? systemClock;

  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "settlement") throw notFound();
      await editableSettlement(tx, ctx, row.ownerId, false);
      return row;
    },
    database,
  );
  if (doc.status !== "pending_upload") return { documentId: doc.id, status: doc.status };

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
      const settlement = await editableSettlement(tx, ctx, doc.ownerId, true);
      const [current] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, doc.id), eq(documents.orgId, ctx.orgId)));
      if (current && current.status !== "pending_upload") {
        return { documentId: doc.id, status: current.status };
      }
      if ((await uploadedFiles(tx, ctx.orgId, settlement.id)) >= MAX_EVIDENCE_FILES) {
        throw tooMany();
      }
      await tx
        .update(documents)
        .set({ status: "uploaded", uploadedAt: clock.now(), sizeBytes: head.sizeBytes })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.orgId, ctx.orgId),
            eq(documents.status, "pending_upload"),
          ),
        );
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "settlement.evidence_added",
        entity: { type: "settlement", id: settlement.id },
        propertyId: settlement.propertyId,
        // Never the file name (N6): the document id, type and size.
        after: { documentId: doc.id, contentType: doc.contentType, sizeBytes: head.sizeBytes },
      });
      return { documentId: doc.id, status: "uploaded" };
    },
    database,
  );
}

/**
 * The authorised download of a piece of evidence (AC9): a presigned GET valid 60 seconds, served
 * as an attachment. Every refusal is `NOT_FOUND`: another organisation's file, an unknown one, a
 * pending upload, a file outside the caller's scope, a role without `checkout.view`, another
 * resident's, a draft settlement for the resident, a support operator.
 */
export async function authorizeEvidenceDownload(
  ctx: AuthzCtx,
  documentId: string,
  deps: SettlementDeps = {},
): Promise<{ url: string }> {
  if (!UUID.test(documentId) || ctx.support) throw notFound();
  try {
    authorize(ctx, "checkout.view");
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
      if (!row || row.ownerType !== "settlement" || row.status === "pending_upload") {
        throw notFound();
      }
      const [settlement] = await tx
        .select()
        .from(settlements)
        .where(and(eq(settlements.id, row.ownerId), eq(settlements.orgId, ctx.orgId)));
      if (!settlement) throw notFound();
      const [resident] = await tx
        .select({ userId: residents.userId })
        .from(residents)
        .where(and(eq(residents.id, settlement.residentId), eq(residents.orgId, ctx.orgId)));
      try {
        const access = authorize(ctx, "checkout.view", {
          orgId: ctx.orgId,
          propertyId: settlement.propertyId,
          residentUserId: resident?.userId ?? null,
        });
        if (access === "own" && !RESIDENT_VISIBLE_STATUSES.includes(settlement.status)) {
          throw notFound();
        }
      } catch {
        throw notFound();
      }
      return row;
    },
    deps.database ?? db(),
  );
  const url = await (deps.storage ?? getStorage()).presignDownload({
    key: doc.storageKey,
    fileName: doc.fileName,
    contentType: doc.contentType,
    expiresInSeconds: EVIDENCE_URL_SECONDS,
  });
  return { url };
}
