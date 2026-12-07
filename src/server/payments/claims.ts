import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { PAYMENT_MAX_PAISE, needsReference } from "@/lib/payments/labels";
import { recordAudit } from "../audit/record";
import {
  UUID,
  clockOf,
  dateField,
  idempotencyKeyField,
  notFound,
  validation,
  type BillingDeps,
} from "../billing/common";
import { db } from "../db/client";
import { documents, payments, residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import {
  getStorage,
  isAllowedContentType,
  MAGIC_BYTES,
  matchesContentType,
  newStorageKey,
  type FileStorage,
  type PresignedUpload,
} from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { uniqueViolation } from "../inventory/common";
import { insertAllocations, lockOpenInvoices } from "./allocate";
import { NOTE_MAX, REFERENCE_MAX, notifyResident, requireStaff } from "./record";
import { settlePayment } from "./settle";

/*
 * Payment claims and proof review (spec F8.2, A112): a resident reports money paid another way
 * with a proof file; staff review the proof. The proof follows the ticket-photo pattern: a
 * `documents` row (`owner_type = 'payment'`, owned by the resident until it is attached to a
 * claim), PDF/JPEG/PNG/WebP, `MAX_UPLOAD_BYTES`, a magic-number check, private. A claim is a
 * `pending` payment with `proof_status = pending`: no receipt and no ledger posting until staff
 * accept it.
 */

/** Presigned URLs live this long: the redirect is followed at once. */
export const PROOF_URL_SECONDS = 60;
const UPLOAD_URL_SECONDS = 15 * 60;
const FILE_NAME_MAX = 120;
const CLAIM_METHODS = ["bank_transfer", "upi_offline", "cash"] as const;

export interface ClaimDeps extends BillingDeps {
  storage?: FileStorage;
  limits?: BillingDeps["limits"] & {
    MAX_UPLOAD_BYTES?: number;
    PAYMENT_CLAIMS_MAX_PENDING?: number;
  };
}

function cleanFileName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, FILE_NAME_MAX) || "proof";
}

export const requestProofUploadSchema = z.strictObject({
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
export const confirmProofUploadSchema = z.strictObject({ documentId: z.string().max(64) });

/** The resident record of the signed-in account; staff and anyone else are `FORBIDDEN`. */
async function ownResidentId(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  ctx: AuthzCtx,
  lock = false,
): Promise<string> {
  if (authorize(ctx, "payment.record") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const query = tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row.id;
}

function limitBytes(deps: ClaimDeps): number {
  return deps.limits?.MAX_UPLOAD_BYTES ?? env().MAX_UPLOAD_BYTES;
}

export interface ProofUpload {
  documentId: string;
  upload: PresignedUpload;
}

/**
 * `requestProofUpload` (`payment.record` ◐): the resident asks to upload a proof of a payment
 * they made another way. Refuses a type outside PDF/JPEG/PNG/WebP (`FILE_TYPE_NOT_ALLOWED`) and a
 * size over `MAX_UPLOAD_BYTES` (`FILE_TOO_LARGE`) before anything is stored.
 */
export async function requestProofUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof requestProofUploadSchema>,
  deps: ClaimDeps = {},
): Promise<ProofUpload> {
  const input = requestProofUploadSchema.parse(rawInput);
  if (authorize(ctx, "payment.record") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const limit = limitBytes(deps);
  if (!isAllowedContentType(input.contentType)) {
    throw new AppError("FILE_TYPE_NOT_ALLOWED", "Upload a PDF, JPEG, PNG or WebP file.", {
      contentType: ["Upload a PDF, JPEG, PNG or WebP file."],
    });
  }
  if (input.sizeBytes > limit) {
    const message = `That file is too large. The limit is ${Math.floor(limit / 1_048_576)} MB.`;
    throw new AppError("FILE_TOO_LARGE", message, { sizeBytes: [message] });
  }
  const key = newStorageKey(ctx.orgId);
  const documentId = await withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      const [row] = await tx
        .insert(documents)
        .values({
          orgId: ctx.orgId,
          ownerType: "payment",
          ownerId: residentId,
          kind: "payment_proof",
          storageKey: key,
          fileName: input.fileName,
          contentType: input.contentType as never,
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
 * `confirmProofUpload`: after the browser's upload, checks that the object exists
 * (`UPLOAD_MISSING`), is within the size limit and that its first bytes match the declared type
 * (`UPLOAD_MISMATCH`), then marks the document `uploaded`. Idempotent. Another resident's
 * document is `NOT_FOUND`.
 */
export async function confirmProofUpload(
  ctx: AuthzCtx,
  rawInput: z.input<typeof confirmProofUploadSchema>,
  deps: ClaimDeps = {},
): Promise<{ documentId: string; status: string }> {
  const { documentId } = confirmProofUploadSchema.parse(rawInput);
  if (!UUID.test(documentId)) throw notFound();
  const database = deps.database ?? db();
  const doc = await withTenant(
    ctx,
    async (tx) => {
      const residentId = await ownResidentId(tx, ctx);
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.orgId, ctx.orgId)));
      if (!row || row.ownerType !== "payment" || row.ownerId !== residentId) throw notFound();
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
    head.sizeBytes > limitBytes(deps) ||
    !isAllowedContentType(doc.contentType) ||
    !matchesContentType(head.head, doc.contentType)
  ) {
    throw new AppError(
      "UPLOAD_MISMATCH",
      "That file isn't what it says it is. Upload a real PDF, JPEG, PNG or WebP file.",
    );
  }
  await withTenant(
    ctx,
    (tx) =>
      tx
        .update(documents)
        .set({ status: "uploaded", uploadedAt: clockOf(deps).now(), sizeBytes: head.sizeBytes })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.orgId, ctx.orgId),
            eq(documents.status, "pending_upload"),
          ),
        ),
    database,
  );
  return { documentId: doc.id, status: "uploaded" };
}

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters.`)
    .optional()
    .transform((value) => (value ? value : undefined));

export const submitPaymentClaimSchema = z
  .strictObject({
    amountPaise: z
      .number({ error: "Enter the amount." })
      .int("Enter the amount in whole paise.")
      .min(1, "The amount must be more than zero.")
      .max(PAYMENT_MAX_PAISE, "That amount is too large."),
    method: z.enum(CLAIM_METHODS, { error: "Choose how you paid." }),
    paidOn: dateField("the date you paid"),
    reference: optionalText(REFERENCE_MAX, "The reference"),
    note: optionalText(NOTE_MAX, "The note"),
    proofDocumentId: z.string({ error: "Attach a proof of payment." }).max(64),
    idempotencyKey: idempotencyKeyField,
  })
  .superRefine((value, context) => {
    if (needsReference(value.method) && !value.reference) {
      context.addIssue({
        code: "custom",
        path: ["reference"],
        message: "Enter the transaction reference (UTR).",
      });
    }
  });

export interface SubmittedClaim {
  paymentId: string;
  existing: boolean;
}

/**
 * `submitPaymentClaim` (`payment.record` ◐, AC18): the resident reports a payment made another
 * way, with the proof they uploaded. A `pending` payment with `proof_status = pending`: no
 * receipt, no ledger posting. At most `PAYMENT_CLAIMS_MAX_PENDING` pending claims per resident
 * (`TOO_MANY_CLAIMS`). A retry with the same key returns the first claim. Errors
 * `VALIDATION_FAILED`, `NOT_FOUND` (a proof that isn't theirs), `FORBIDDEN` (staff),
 * `ORG_READ_ONLY`. Audited `payment.claimed`.
 */
export async function submitPaymentClaim(
  ctx: AuthzCtx,
  rawInput: z.input<typeof submitPaymentClaimSchema>,
  deps: ClaimDeps = {},
): Promise<SubmittedClaim> {
  const input = submitPaymentClaimSchema.parse(rawInput);
  if (authorize(ctx, "payment.record") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const now = clockOf(deps).now();
  const maxPending = deps.limits?.PAYMENT_CLAIMS_MAX_PENDING ?? env().PAYMENT_CLAIMS_MAX_PENDING;
  const database = deps.database ?? db();
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const residentId = await ownResidentId(tx, ctx, true);
        const [seen] = await tx
          .select({ id: payments.id, residentId: payments.residentId })
          .from(payments)
          .where(
            and(eq(payments.orgId, ctx.orgId), eq(payments.idempotencyKey, input.idempotencyKey)),
          );
        if (seen) {
          if (seen.residentId !== residentId) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return { paymentId: seen.id, existing: true };
        }
        if (!UUID.test(input.proofDocumentId)) throw notFound();
        const [proof] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, input.proofDocumentId), eq(documents.orgId, ctx.orgId)));
        if (
          !proof ||
          proof.ownerType !== "payment" ||
          proof.ownerId !== residentId ||
          proof.status === "pending_upload"
        ) {
          throw notFound();
        }
        const [used] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.orgId, ctx.orgId), eq(payments.proofDocumentId, proof.id)));
        if (used) throw validation("proofDocumentId", "That proof is already attached to a claim.");

        const { rows: places } = await tx.execute<{ property_id: string; timezone: string }>(sql`
          select s.property_id, p.timezone from stays s
            join properties p on p.id = s.property_id and p.org_id = s.org_id
           where s.org_id = ${ctx.orgId} and s.resident_id = ${residentId} and s.kind = 'stay'
             and s.status in ('active', 'ended') and s.billing_start is not null
           order by (s.status = 'active') desc, s.billing_start desc limit 1`);
        const place = places[0];
        if (!place) throw validation("residentId", "You have no stay to attach a payment to.");
        if (input.paidOn > propertyDate(now, place.timezone)) {
          throw validation("paidOn", "The date can't be in the future.");
        }
        const { rows: pending } = await tx.execute<{ n: string }>(sql`
          select count(*)::text as n from payments
           where org_id = ${ctx.orgId} and resident_id = ${residentId}
             and proof_status = 'pending' and status = 'pending'`);
        if (Number(pending[0]!.n) >= maxPending) {
          throw new AppError(
            "TOO_MANY_CLAIMS",
            `You already have ${maxPending} payments waiting for review. Wait for them to be reviewed.`,
          );
        }
        const paymentId = randomUUID();
        await tx.insert(payments).values({
          id: paymentId,
          orgId: ctx.orgId,
          propertyId: place.property_id,
          residentId,
          method: input.method,
          status: "pending",
          amountPaise: input.amountPaise,
          receivedOn: input.paidOn,
          reference: input.reference ?? null,
          note: input.note ?? null,
          proofDocumentId: proof.id,
          proofStatus: "pending",
          idempotencyKey: input.idempotencyKey,
        });
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "payment.claimed",
          entity: { type: "payment", id: paymentId },
          propertyId: place.property_id,
          after: {
            amountPaise: input.amountPaise,
            method: input.method,
            proofDocumentId: proof.id,
          },
        });
        return { paymentId, existing: false };
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "payments_org_idempotency_key") {
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}

export const reviewPaymentProofSchema = z
  .strictObject({
    paymentId: z.string().max(64),
    decision: z.enum(["accept", "reject"], { error: "Choose accept or reject." }),
    note: optionalText(NOTE_MAX, "The note"),
  })
  .superRefine((value, context) => {
    if (value.decision === "reject" && !value.note) {
      context.addIssue({
        code: "custom",
        path: ["note"],
        message: "Say why you are rejecting it.",
      });
    }
  });

export interface ReviewedClaim {
  paymentId: string;
  status: "succeeded" | "failed";
  receiptNumber: string | null;
}

/**
 * `reviewPaymentProof` (`payment.record` staff, AC18): accept makes the claim `succeeded` with
 * `received_on` = the date they paid, allocation, receipt, ledger and a resident notice; reject
 * makes it `failed` with `proof_status = rejected` and the note (required). A claim that is no
 * longer pending is `INVALID_TRANSITION`. Audited `payment.proof_reviewed`.
 */
export async function reviewPaymentProof(
  ctx: AuthzCtx,
  rawInput: z.input<typeof reviewPaymentProofSchema>,
  deps: BillingDeps = {},
): Promise<ReviewedClaim> {
  const input = reviewPaymentProofSchema.parse(rawInput);
  requireStaff(ctx, "payment.record");
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if (!UUID.test(input.paymentId)) throw notFound();
      const [seen] = await tx
        .select({
          id: payments.id,
          propertyId: payments.propertyId,
          residentId: payments.residentId,
        })
        .from(payments)
        .where(and(eq(payments.id, input.paymentId), eq(payments.orgId, ctx.orgId)));
      if (!seen) throw notFound();
      authorize(ctx, "payment.record", { orgId: ctx.orgId, propertyId: seen.propertyId });
      // Lock order: the resident, the invoices, then the payment.
      await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
        .for("update");
      await lockOpenInvoices(tx, ctx.orgId, seen.residentId, seen.propertyId);
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, seen.id))
        .for("update");
      if (!payment || payment.proofStatus !== "pending" || payment.status !== "pending") {
        throw new AppError("INVALID_TRANSITION", "This claim has already been reviewed.");
      }
      const actor = { userId: ctx.userId, role: ctx.role };
      if (input.decision === "reject") {
        await tx
          .update(payments)
          .set({
            status: "failed",
            failureCode: "PROOF_REJECTED",
            proofStatus: "rejected",
            reviewNote: input.note!,
            reviewedBy: ctx.userId,
            reviewedAt: now,
          })
          .where(eq(payments.id, payment.id));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor,
          action: "payment.proof_reviewed",
          entity: { type: "payment", id: payment.id },
          propertyId: payment.propertyId,
          reason: input.note!,
          before: { proofStatus: "pending" },
          after: { proofStatus: "rejected" },
        });
        await notifyResident(tx, ctx, {
          residentId: payment.residentId,
          title: "A payment you reported was not accepted",
          paymentId: payment.id,
          event: "rejected",
          now,
        });
        return { paymentId: payment.id, status: "failed", receiptNumber: null };
      }

      const settled = await settlePayment(
        tx,
        {
          id: payment.id,
          orgId: ctx.orgId,
          propertyId: payment.propertyId,
          residentId: payment.residentId,
          amountPaise: payment.amountPaise,
          method: payment.method,
          reference: payment.reference,
          providerPaymentId: null,
        },
        { strict: false, receivedOn: payment.receivedOn!, recordedBy: ctx.userId },
      );
      await tx
        .update(payments)
        .set({
          status: "succeeded",
          proofStatus: "accepted",
          reviewNote: input.note ?? null,
          reviewedBy: ctx.userId,
          reviewedAt: now,
          receiptNumber: settled.receiptNumber,
          snapshot: settled.snapshot,
          ledgerTransactionId: settled.ledgerTransactionId,
        })
        .where(eq(payments.id, payment.id));
      await insertAllocations(tx, ctx.orgId, payment.id, settled.allocations);
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor,
        action: "payment.proof_reviewed",
        entity: { type: "payment", id: payment.id },
        propertyId: payment.propertyId,
        reason: input.note ?? null,
        before: { proofStatus: "pending" },
        after: {
          proofStatus: "accepted",
          receiptNumber: settled.receiptNumber,
          amountPaise: payment.amountPaise,
          creditPaise: settled.creditPaise,
        },
      });
      await notifyResident(tx, ctx, {
        residentId: payment.residentId,
        title: `Payment received: ${settled.receiptNumber}`,
        paymentId: payment.id,
        event: "accepted",
        now,
      });
      return { paymentId: payment.id, status: "succeeded", receiptNumber: settled.receiptNumber };
    },
    deps.database ?? db(),
  );
}

/**
 * The authorised download of a proof file (AC18): a presigned GET valid 60 seconds, served as an
 * attachment. Staff with `ledger.view` in the claim's property scope, or the claim's own resident
 * (also before the proof is attached to a claim). Every refusal is `NOT_FOUND`: another resident,
 * a warden, a support operator under a grant, another organisation, a pending upload. Each staff
 * download is audited `document.viewed`.
 */
export async function authorizeProofDownload(
  ctx: AuthzCtx,
  documentId: string,
  deps: ClaimDeps = {},
): Promise<{ url: string }> {
  if (!UUID.test(documentId)) throw notFound();
  if (ctx.support) throw notFound();
  try {
    authorize(ctx, "ledger.view");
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
      if (!row || row.ownerType !== "payment" || row.status === "pending_upload") throw notFound();
      const [claim] = await tx
        .select({
          id: payments.id,
          propertyId: payments.propertyId,
          residentUserId: residents.userId,
        })
        .from(payments)
        .innerJoin(
          residents,
          and(eq(residents.id, payments.residentId), eq(residents.orgId, payments.orgId)),
        )
        .where(and(eq(payments.orgId, ctx.orgId), eq(payments.proofDocumentId, row.id)));
      const [owner] = await tx
        .select({ userId: residents.userId })
        .from(residents)
        .where(and(eq(residents.id, row.ownerId), eq(residents.orgId, ctx.orgId)));
      const isResident = authorize(ctx, "ledger.view") === "own";
      if (isResident) {
        if (!owner || owner.userId !== ctx.userId) throw notFound();
        return row;
      }
      if (!claim) throw notFound();
      try {
        authorize(ctx, "ledger.view", { orgId: ctx.orgId, propertyId: claim.propertyId });
      } catch {
        throw notFound();
      }
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "document.viewed",
        entity: { type: "document", id: row.id },
        propertyId: claim.propertyId,
        after: { paymentId: claim.id, kind: row.kind },
      });
      return row;
    },
    deps.database ?? db(),
  );
  const url = await (deps.storage ?? getStorage()).presignDownload({
    key: doc.storageKey,
    fileName: doc.fileName,
    contentType: doc.contentType,
    expiresInSeconds: PROOF_URL_SECONDS,
  });
  return { url };
}
