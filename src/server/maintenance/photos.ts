import "server-only";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { PHOTO_CONTENT_TYPES } from "@/lib/maintenance";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { documents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { getStorage, MAGIC_BYTES, matchesContentType, newStorageKey } from "../files";
import type { PresignedUpload } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import {
  idField,
  loadTicket,
  maxPhotos,
  notFound,
  snapshotOf,
  UUID,
  type MaintenanceDeps,
} from "./common";

/*
 * Ticket photos (F12.1 photos, F12.2 restricted attachments, spec maintenance): the residents
 * feature's storage (ADR-011) with a narrower rule: JPEG, PNG and WebP only, at most
 * `TICKET_MAX_PHOTOS` per ticket, the residents' size cap and magic-number check, only while the
 * ticket is not closed, never deleted. A photo is a `documents` row owned by the ticket
 * (`owner_type = 'ticket'`, kind `photo`); the residents code filters `owner_type = 'resident'`,
 * so the two never mix.
 */

/** Presigned URLs live this long: the redirect is followed at once. */
export const PHOTO_URL_SECONDS = 60;
const UPLOAD_URL_SECONDS = 15 * 60;
const FILE_NAME_MAX = 120;

const IMAGE_TYPES: readonly string[] = PHOTO_CONTENT_TYPES;
const TYPE_MESSAGE = "Upload a JPEG, PNG or WebP photo.";

export const requestTicketPhotoUploadSchema = z.strictObject({
  ticketId: idField,
  fileName: z
    .string({ error: "Choose a photo." })
    .trim()
    .min(1, "Choose a photo.")
    .max(255, "Use a shorter file name.")
    .transform((value) => cleanFileName(value)),
  contentType: z.string({ error: "Choose a photo." }).trim().max(100),
  sizeBytes: z
    .number({ error: "Choose a photo." })
    .int("Choose a photo.")
    .min(1, "That file is empty."),
});
export const confirmTicketPhotoUploadSchema = z.strictObject({ documentId: idField });

function cleanFileName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, FILE_NAME_MAX) || "photo";
}

/** The limits pages tell the browser (`MAX_UPLOAD_BYTES`, `TICKET_MAX_PHOTOS`). */
export function photoLimits(): { maxBytes: number; maxPhotos: number } {
  return { maxBytes: env().MAX_UPLOAD_BYTES, maxPhotos: env().TICKET_MAX_PHOTOS };
}

function maxUploadBytes(deps: MaintenanceDeps): number {
  return deps.limits?.MAX_UPLOAD_BYTES ?? env().MAX_UPLOAD_BYTES;
}

function tooMany(limit: number): AppError {
  return new AppError("TOO_MANY_PHOTOS", `A ticket can have at most ${limit} photos.`, {
    file: [`A ticket can have at most ${limit} photos.`],
  });
}

/** Photos that count toward the limit: uploaded ones (a pending upload is not counted). */
async function uploadedPhotos(tx: Transaction, orgId: string, ticketId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.ownerType, "ticket"),
        eq(documents.ownerId, ticketId),
        ne(documents.status, "pending_upload"),
      ),
    );
  return row?.n ?? 0;
}

function assertOpen(status: string): void {
  if (status === "closed") {
    throw new AppError("INVALID_TRANSITION", "This ticket is closed. Reopen it to add photos.");
  }
}

export interface PhotoUpload {
  documentId: string;
  upload: PresignedUpload;
}

/**
 * `requestTicketPhotoUpload` (`ticket.manage`, AC10): for a ticket the caller may change (the
 * raiser, the linked resident, the assignee or a triage role) that is not closed. Refuses a
 * type other than JPEG/PNG/WebP (`FILE_TYPE_NOT_ALLOWED`), a size over `MAX_UPLOAD_BYTES`
 * (`FILE_TOO_LARGE`) and a fourth photo (`TOO_MANY_PHOTOS`) before anything is stored. Creates
 * the document `pending_upload` and returns a presigned POST for exactly its key, type and size.
 */
export async function requestTicketPhotoUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestTicketPhotoUploadSchema>,
  deps: MaintenanceDeps = {},
): Promise<PhotoUpload> {
  const input = requestTicketPhotoUploadSchema.parse(rawInput);
  authorize(ctx, "ticket.manage");
  if (!IMAGE_TYPES.includes(input.contentType)) {
    throw new AppError("FILE_TYPE_NOT_ALLOWED", TYPE_MESSAGE, { contentType: [TYPE_MESSAGE] });
  }
  const limit = maxUploadBytes(deps);
  if (input.sizeBytes > limit) {
    const message = `That photo is too large. The limit is ${Math.floor(limit / 1_048_576)} MB.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const key = newStorageKey(ctx.orgId);
  const documentId = await withTenant(
    ctx,
    async (tx) => {
      const { ticket } = await loadTicket(tx, ctx, "ticket.manage", input.ticketId);
      assertOpen(ticket.status);
      if ((await uploadedPhotos(tx, ctx.orgId, ticket.id)) >= maxPhotos(deps)) {
        throw tooMany(maxPhotos(deps));
      }
      const [row] = await tx
        .insert(documents)
        .values({
          orgId: ctx.orgId,
          ownerType: "ticket",
          ownerId: ticket.id,
          kind: "photo",
          storageKey: key,
          fileName: input.fileName,
          contentType: input.contentType as (typeof PHOTO_CONTENT_TYPES)[number],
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
 * `confirmTicketPhotoUpload` (AC10): after the browser's upload, checks that the object exists
 * (`UPLOAD_MISSING`), is within the size limit and that its first bytes match the declared type
 * (`UPLOAD_MISMATCH`: a `.png` that is really HTML), then marks the document `uploaded` under
 * the ticket's row lock, which also re-checks the closed status and the photo limit. Idempotent:
 * confirming again returns the same photo. Audited as `ticket.photo_added`.
 */
export async function confirmTicketPhotoUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmTicketPhotoUploadSchema>,
  deps: MaintenanceDeps = {},
): Promise<{ documentId: string; status: string }> {
  const { documentId } = confirmTicketPhotoUploadSchema.parse(rawInput);
  authorize(ctx, "ticket.manage");
  if (!UUID.test(documentId)) throw notFound();
  const database = deps.database ?? db();

  const doc = await withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "ticket") throw notFound();
      await loadTicket(tx, ctx, "ticket.manage", row.ownerId);
      return row;
    },
    database,
  );
  if (doc.status !== "pending_upload") return { documentId: doc.id, status: doc.status };

  // The storage call is made outside any transaction (it is a network call).
  const head = await (deps.storage ?? getStorage()).readHead(doc.storageKey, MAGIC_BYTES);
  if (!head.exists) {
    throw new AppError("UPLOAD_MISSING", "We didn't receive the photo. Please upload it again.");
  }
  if (
    head.sizeBytes < 1 ||
    head.sizeBytes > maxUploadBytes(deps) ||
    !IMAGE_TYPES.includes(doc.contentType) ||
    !matchesContentType(head.head, doc.contentType)
  ) {
    throw new AppError(
      "UPLOAD_MISMATCH",
      "That file isn't what it says it is. Upload a real JPEG, PNG or WebP photo.",
    );
  }

  return withTenant(
    ctx,
    async (tx) => {
      const { ticket } = await loadTicket(tx, ctx, "ticket.manage", doc.ownerId, "update");
      const [current] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, doc.id), eq(documents.orgId, ctx.orgId)));
      // A concurrent confirm won: same photo, nothing more to record.
      if (current && current.status !== "pending_upload") {
        return { documentId: doc.id, status: current.status };
      }
      assertOpen(ticket.status);
      if ((await uploadedPhotos(tx, ctx.orgId, ticket.id)) >= maxPhotos(deps)) {
        throw tooMany(maxPhotos(deps));
      }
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
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "ticket.photo_added",
        entity: { type: "ticket", id: ticket.id },
        propertyId: ticket.propertyId,
        // Never the file name (N6): the document id, type and size.
        after: {
          ...snapshotOf(ticket),
          documentId: doc.id,
          contentType: doc.contentType,
          sizeBytes: head.sizeBytes,
        },
      });
      return { documentId: doc.id, status: "uploaded" };
    },
    database,
  );
}

export interface TicketPhoto {
  id: string;
  uploadedAt: Date | null;
}

/** The uploaded photos of a ticket (a pending upload isn't shown), oldest first. */
export async function photosOf(
  tx: Transaction,
  orgId: string,
  ticketId: string,
): Promise<TicketPhoto[]> {
  return tx
    .select({ id: documents.id, uploadedAt: documents.uploadedAt })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.ownerType, "ticket"),
        eq(documents.ownerId, ticketId),
        ne(documents.status, "pending_upload"),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
}

/**
 * The authorised download of a ticket photo (AC10): a presigned GET, valid 60 seconds, served as
 * an attachment. Every refusal is `NOT_FOUND`, never `FORBIDDEN`: another organisation's photo,
 * an unknown one, a pending upload, a resident document, another resident's ticket, a
 * maintenance member's unassigned ticket, a role without `ticket.view`, a support operator.
 */
export async function authorizeTicketPhotoDownload(
  ctx: AuthzCtx,
  documentId: string,
  deps: MaintenanceDeps = {},
): Promise<{ url: string }> {
  if (!UUID.test(documentId)) throw notFound();
  try {
    authorize(ctx, "ticket.view");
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
      if (!row || row.ownerType !== "ticket" || row.status === "pending_upload") throw notFound();
      await loadTicket(tx, ctx, "ticket.view", row.ownerId).catch(() => {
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
    expiresInSeconds: PHOTO_URL_SECONDS,
  });
  return { url };
}
