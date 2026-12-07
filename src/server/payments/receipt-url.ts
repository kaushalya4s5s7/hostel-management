import "server-only";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { ReceiptSnapshot } from "@/lib/payments/snapshot";
import { UUID, notFound, type BillingDeps } from "../billing/common";
import { db } from "../db/client";
import { payments, residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { getStorage, type FileStorage } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { renderReceiptPdf } from "./receipt-pdf";

/** A presigned download lives this long (ADR-011). */
export const RECEIPT_URL_SECONDS = 60;

export const receiptPdfSchema = z.strictObject({ paymentId: z.string().max(64) });

export interface ReceiptDeps extends BillingDeps {
  storage?: FileStorage;
  /** For tests: counts renders. */
  render?: typeof renderReceiptPdf;
}

/** The storage key of a payment's REVERSED PDF: a uuid derived from the payment's. */
export function reversedReceiptKeyId(paymentId: string): string {
  const hex = createHash("sha256").update(`${paymentId}:reversed`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * `receiptPdfUrl` (`ledger.view`, AC8, F8.2): a 60 second presigned URL serving the receipt as an
 * attachment `RCT-000123.pdf`, for staff in the payment's property scope or the payment's own
 * resident. The first download renders the PDF from the snapshot and stores it privately under
 * a key derived from the payment's id (a reversed payment has its own, REVERSED-marked); later
 * ones reuse it. The payment row is locked meanwhile, so two first downloads render and store
 * once. A pending or failed payment has no receipt, and every refusal (no `ledger.view`, another
 * organisation, a property outside the scope, another resident's payment, an unknown id, no
 * receipt) is the same `NOT_FOUND`. A failed storage write leaves nothing recorded. Not audited.
 */
export async function receiptPdfUrl(
  ctx: AuthzCtx,
  rawInput: z.input<typeof receiptPdfSchema>,
  deps: ReceiptDeps = {},
): Promise<{ url: string; fileName: string }> {
  const input = receiptPdfSchema.parse(rawInput);
  if (!UUID.test(input.paymentId)) throw notFound();
  try {
    authorize(ctx, "ledger.view");
  } catch {
    throw notFound();
  }
  const storage = deps.storage ?? getStorage();
  const render = deps.render ?? renderReceiptPdf;

  const target = await withTenant(
    ctx,
    async (tx) => {
      const [seen] = await tx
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
        .where(and(eq(payments.id, input.paymentId), eq(payments.orgId, ctx.orgId)));
      if (!seen) throw notFound();
      try {
        authorize(ctx, "ledger.view", {
          orgId: ctx.orgId,
          propertyId: seen.propertyId,
          residentUserId: seen.residentUserId,
        });
      } catch {
        throw notFound();
      }
      // Serialises two first downloads: the second waits here and then finds the PDF stored.
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, seen.id))
        .for("update");
      if (!payment || !payment.receiptNumber || !payment.snapshot) throw notFound();
      const reversed = payment.status === "reversed";
      const storageKey = `org/${ctx.orgId}/${reversed ? reversedReceiptKeyId(payment.id) : payment.id}`;
      const stored = reversed ? payment.reversedPdfStoredAt : payment.pdfStoredAt;
      if (!stored) {
        try {
          const bytes = await render(payment.snapshot as ReceiptSnapshot, { reversed });
          await storage.putObject({ key: storageKey, body: bytes, contentType: "application/pdf" });
        } catch {
          // Nothing is recorded: the next download tries again.
          throw new AppError("INTERNAL", "The receipt couldn't be prepared. Please try again.");
        }
        await tx
          .update(payments)
          .set(reversed ? { reversedPdfStoredAt: sql`now()` } : { pdfStoredAt: sql`now()` })
          .where(eq(payments.id, payment.id));
      }
      return { storageKey, fileName: `${payment.receiptNumber}.pdf` };
    },
    deps.database ?? db(),
  );

  const url = await storage.presignDownload({
    key: target.storageKey,
    fileName: target.fileName,
    contentType: "application/pdf",
    expiresInSeconds: RECEIPT_URL_SECONDS,
  });
  return { url, fileName: target.fileName };
}
