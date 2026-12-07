import "server-only";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { documents, residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import {
  getStorage,
  isAllowedContentType,
  MAGIC_BYTES,
  matchesContentType,
  newStorageKey,
  type PresignedUpload,
} from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { idField, loadResidentOwnOrStaff, notFound, UUID, type ResidentDeps } from "./common";

/*
 * Documents of a resident (F4.2, spec residents): upload with a presigned POST, confirm with a
 * magic-number check, list, and download through a short-lived presigned GET. The bytes never
 * pass through the app; the database keeps only the record. An ID proof is seen only by roles
 * with `document.identity.view` (owner, admin), and every view of one is audited.
 */

/** Presigned URLs live this long: the redirect is followed at once. */
export const DOWNLOAD_URL_SECONDS = 60;
const UPLOAD_URL_SECONDS = 15 * 60;
const FILE_NAME_MAX = 120;

export const UPLOAD_KINDS = ["id_proof", "agreement", "photo"] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];
export const KIND_LABELS: Record<UploadKind, string> = {
  id_proof: "ID proof",
  agreement: "Agreement",
  photo: "Photo",
};

export const requestUploadSchema = z.strictObject({
  residentId: idField,
  kind: z.enum(UPLOAD_KINDS, { error: "Choose what you are uploading." }),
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
export const confirmUploadSchema = z.strictObject({ documentId: idField });

/** The name as shown in lists: no path, no control characters, at most 120 characters. */
function cleanFileName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, FILE_NAME_MAX) || "document";
}

/** `MAX_UPLOAD_BYTES` for pages that tell the browser the limit. */
export function uploadLimitBytes(): number {
  return env().MAX_UPLOAD_BYTES;
}

function maxUploadBytes(deps: ResidentDeps): number {
  return deps.limits?.MAX_UPLOAD_BYTES ?? env().MAX_UPLOAD_BYTES;
}

export interface UploadTicket {
  documentId: string;
  upload: PresignedUpload;
}

/**
 * `requestUpload` (`resident.manage`, or the resident for their own record; AC4): refuses a type
 * outside PDF/JPEG/PNG/WebP (`FILE_TYPE_NOT_ALLOWED`) or a size over `MAX_UPLOAD_BYTES`
 * (`FILE_TOO_LARGE`) before anything is stored. Creates the document `pending_upload` and returns
 * a presigned POST for exactly its key, type and size range. A pending document is not shown.
 */
export async function requestUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestUploadSchema>,
  deps: ResidentDeps = {},
): Promise<UploadTicket> {
  const input = requestUploadSchema.parse(rawInput);
  authorize(ctx, "resident.manage");
  const limit = maxUploadBytes(deps);
  if (!isAllowedContentType(input.contentType)) {
    throw new AppError("FILE_TYPE_NOT_ALLOWED", "Upload a PDF, JPEG, PNG or WebP file.", {
      contentType: ["Upload a PDF, JPEG, PNG or WebP file."],
    });
  }
  if (input.sizeBytes > limit) {
    const message = `That file is too large. The limit is ${Math.floor(limit / 1_048_576)} MB.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const contentType = input.contentType;
  const key = newStorageKey(ctx.orgId);
  const documentId = await withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.manage", input.residentId);
      const [row] = await tx
        .insert(documents)
        .values({
          orgId: ctx.orgId,
          ownerType: "resident",
          ownerId: resident.id,
          kind: input.kind,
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
 * `confirmUpload` (AC4): after the browser's upload, checks that the object exists
 * (`UPLOAD_MISSING`), that its size is within the limit and that its first bytes match the
 * declared type (`UPLOAD_MISMATCH`: a `.png` that is really HTML), then marks the document
 * `uploaded`. Idempotent: confirming again returns the same document. A new ID proof after a
 * rejection sets the resident's verification back to `pending` (AC6). Audited `document.uploaded`.
 */
export async function confirmUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmUploadSchema>,
  deps: ResidentDeps = {},
): Promise<{ documentId: string; status: string }> {
  const { documentId } = confirmUploadSchema.parse(rawInput);
  authorize(ctx, "resident.manage");
  if (!UUID.test(documentId)) throw notFound();
  const database = deps.database ?? db();

  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "resident") throw notFound();
      await loadResidentOwnOrStaff(tx, ctx, "resident.manage", row.ownerId);
      return row;
    },
    database,
  );
  if (doc.status !== "pending_upload") return { documentId: doc.id, status: doc.status };

  // The storage call is made outside any transaction (it is a network call).
  const head = await (deps.storage ?? getStorage()).readHead(doc.storageKey, MAGIC_BYTES);
  if (!head.exists) {
    throw new AppError("UPLOAD_MISSING", "We didn't receive the file. Please upload it again.");
  }
  if (
    head.sizeBytes < 1 ||
    head.sizeBytes > maxUploadBytes(deps) ||
    !isAllowedContentType(doc.contentType) ||
    !matchesContentType(head.head, doc.contentType)
  ) {
    throw new AppError(
      "UPLOAD_MISMATCH",
      "That file isn't what it says it is. Upload a real PDF, JPEG, PNG or WebP file.",
    );
  }

  return withTenant(
    ctx,
    async (tx) => {
      const [claimed] = await tx
        .update(documents)
        .set({ status: "uploaded", uploadedAt: new Date(), sizeBytes: head.sizeBytes })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.orgId, ctx.orgId),
            eq(documents.status, "pending_upload"),
          ),
        )
        .returning({ id: documents.id });
      // A concurrent confirm won: same document, nothing more to record.
      if (!claimed) return { documentId: doc.id, status: "uploaded" };

      let verificationReset = false;
      if (doc.kind === "id_proof") {
        const reset = await tx
          .update(residents)
          .set({ verificationStatus: "pending", verificationReason: null, updatedAt: new Date() })
          .where(
            and(
              eq(residents.id, doc.ownerId),
              eq(residents.orgId, ctx.orgId),
              eq(residents.verificationStatus, "rejected"),
            ),
          )
          .returning({ id: residents.id });
        verificationReset = reset.length > 0;
      }
      const [resident] = await tx
        .select({ propertyId: residents.preferredPropertyId })
        .from(residents)
        .where(and(eq(residents.id, doc.ownerId), eq(residents.orgId, ctx.orgId)));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "document.uploaded",
        entity: { type: "document", id: doc.id },
        propertyId: resident?.propertyId ?? null,
        after: {
          residentId: doc.ownerId,
          kind: doc.kind,
          contentType: doc.contentType,
          sizeBytes: head.sizeBytes,
          verificationReset,
        },
      });
      return { documentId: doc.id, status: "uploaded" };
    },
    database,
  );
}

export interface DocumentSummary {
  id: string;
  kind: UploadKind;
  status: string;
  uploadedAt: Date | null;
  /** Null for an ID proof the caller may not view. */
  fileName: string | null;
  sizeBytes: number | null;
  canDownload: boolean;
  /**
   * An ID proof's review as the resident sees it (resident-portal): the newest one carries the
   * resident's verification status, an older one is `replaced`. Null for other kinds.
   */
  review: {
    status: "pending" | "verified" | "rejected" | "replaced";
    reason: string | null;
  } | null;
}

export const listDocumentsSchema = z.strictObject({ residentId: idField });

/**
 * The resident's uploaded documents, newest first (a pending upload is not shown). An ID proof
 * is listed without its name or a download for roles lacking `document.identity.view`.
 */
export async function listDocuments(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listDocumentsSchema>,
  deps: ResidentDeps = {},
): Promise<DocumentSummary[]> {
  const { residentId } = listDocumentsSchema.parse(rawInput);
  authorize(ctx, "resident.view");
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", residentId);
      const rows = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, ctx.orgId),
            eq(documents.ownerType, "resident"),
            eq(documents.ownerId, resident.id),
            ne(documents.status, "pending_upload"),
          ),
        )
        .orderBy(desc(documents.createdAt), desc(documents.id));
      const newestIdProof = rows.find((row) => row.kind === "id_proof")?.id;
      return rows.map((row) => {
        const canView =
          row.kind !== "id_proof" ||
          canSee(ctx, "document.identity.view", resident.preferredPropertyId, resident.userId);
        return {
          id: row.id,
          kind: row.kind as UploadKind,
          status: row.status,
          uploadedAt: row.uploadedAt,
          fileName: canView ? row.fileName : null,
          sizeBytes: canView ? row.sizeBytes : null,
          // A resident downloads their own documents (resident-portal, A143 [added]).
          canDownload: canView,
          review:
            row.kind !== "id_proof"
              ? null
              : row.id === newestIdProof
                ? {
                    status: resident.verificationStatus,
                    reason:
                      resident.verificationStatus === "rejected"
                        ? resident.verificationReason
                        : null,
                  }
                : { status: "replaced" as const, reason: null },
        };
      });
    },
    deps.database ?? db(),
  );
}

function canSee(
  ctx: AuthzCtx,
  permission: "document.identity.view",
  propertyId: string | null,
  residentUserId: string | null,
): boolean {
  try {
    authorize(ctx, permission, { orgId: ctx.orgId, propertyId, residentUserId });
    return true;
  } catch {
    return false;
  }
}

/**
 * The authorised download of a document (AC5): a presigned GET, valid 60 seconds, served as an
 * attachment. Another organisation's document, an unknown one, or one the role may not see
 * (an ID proof without `document.identity.view`; a role without `resident.view`; for a resident,
 * anyone's but their own) is `NOT_FOUND`, never `FORBIDDEN`: ids can't be probed. Viewing an ID
 * proof is audited as `document.viewed`, a resident's own included.
 */
export async function authorizeDownload(
  ctx: AuthzCtx,
  documentId: string,
  deps: ResidentDeps = {},
): Promise<{ url: string }> {
  if (!UUID.test(documentId)) throw notFound();
  // Staff, or a resident for their own documents (ownership decides below): every refusal is a 404.
  try {
    authorize(ctx, "resident.view");
  } catch {
    throw notFound();
  }
  const database = deps.database ?? db();
  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "resident" || row.status === "pending_upload") {
        throw notFound();
      }
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", row.ownerId).catch(
        () => {
          throw notFound();
        },
      );
      if (row.kind === "id_proof") {
        try {
          authorize(ctx, "document.identity.view", {
            orgId: ctx.orgId,
            propertyId: resident.preferredPropertyId,
            residentUserId: resident.userId,
          });
        } catch {
          throw notFound();
        }
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "document.viewed",
          entity: { type: "document", id: row.id },
          propertyId: resident.preferredPropertyId,
          after: { residentId: resident.id, kind: row.kind },
        });
      }
      return row;
    },
    database,
  );
  const url = await (deps.storage ?? getStorage()).presignDownload({
    key: doc.storageKey,
    fileName: doc.fileName,
    contentType: doc.contentType,
    expiresInSeconds: DOWNLOAD_URL_SECONDS,
  });
  return { url };
}
