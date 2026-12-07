import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { db } from "../db/client";
import { invoices, residents } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { getStorage, type FileStorage } from "../files";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { UUID, notFound, type BillingDeps } from "./common";
import { renderInvoicePdf } from "./pdf";

/** A presigned download lives this long (ADR-011). */
export const PDF_URL_SECONDS = 60;

export const invoicePdfSchema = z.strictObject({ invoiceId: z.string().max(64) });

export interface PdfDeps extends BillingDeps {
  storage?: FileStorage;
  /** For tests: counts renders. */
  render?: typeof renderInvoicePdf;
}

/**
 * `invoicePdfUrl` (`ledger.view`, AC20, F7.3): a 60 second presigned URL serving the invoice as an
 * attachment `INV-000123.pdf`, for staff in the invoice's property scope or the invoice's own
 * resident. The first download renders the PDF from the snapshot and stores it privately under a
 * key derived from the invoice's id (a void invoice has its own, VOID-marked, under its void
 * correction's id); later ones reuse it. The invoice row is locked meanwhile, so two first
 * downloads render and store once. Every refusal (no `ledger.view`, another organisation, a
 * property outside the scope, another resident's invoice, an unknown id) is the same `NOT_FOUND`.
 * A failed storage write leaves nothing recorded; the next download tries again. Not audited: a
 * download is a read of a non-identity document.
 */
export async function invoicePdfUrl(
  ctx: AuthzCtx,
  rawInput: z.input<typeof invoicePdfSchema>,
  deps: PdfDeps = {},
): Promise<{ url: string; fileName: string }> {
  const input = invoicePdfSchema.parse(rawInput);
  if (!UUID.test(input.invoiceId)) throw notFound();
  try {
    authorize(ctx, "ledger.view");
  } catch {
    throw notFound();
  }
  const storage = deps.storage ?? getStorage();
  const render = deps.render ?? renderInvoicePdf;

  const target = await withTenant(
    ctx,
    async (tx) => {
      const [seen] = await tx
        .select({
          id: invoices.id,
          propertyId: invoices.propertyId,
          residentUserId: residents.userId,
        })
        .from(invoices)
        .innerJoin(
          residents,
          and(eq(residents.id, invoices.residentId), eq(residents.orgId, invoices.orgId)),
        )
        .where(and(eq(invoices.id, input.invoiceId), eq(invoices.orgId, ctx.orgId)));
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
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.id, seen.id))
        .for("update");
      const voided = invoice!.status === "void";
      let key = invoice!.id;
      if (voided) {
        const { rows } = await tx.execute<{ id: string }>(sql`
          select id from invoice_corrections
           where invoice_id = ${invoice!.id} and org_id = ${ctx.orgId} and kind = 'void'
             and status = 'applied'
           order by created_at desc limit 1`);
        // A void always leaves its correction; without one the plain invoice's key is the fallback.
        key = rows[0]?.id ?? invoice!.id;
      }
      const storageKey = `org/${ctx.orgId}/${key}`;
      const stored = voided ? invoice!.voidPdfStoredAt : invoice!.pdfStoredAt;
      if (!stored) {
        let bytes: Uint8Array;
        try {
          bytes = await render(invoice!.snapshot as InvoiceSnapshot, { void: voided });
          await storage.putObject({ key: storageKey, body: bytes, contentType: "application/pdf" });
        } catch {
          // Nothing is recorded: the next download tries again.
          throw new AppError("INTERNAL", "The invoice couldn't be prepared. Please try again.");
        }
        await tx
          .update(invoices)
          .set(voided ? { voidPdfStoredAt: sql`now()` } : { pdfStoredAt: sql`now()` })
          .where(eq(invoices.id, invoice!.id));
      }
      return { storageKey, fileName: `${invoice!.number}.pdf` };
    },
    deps.database ?? db(),
  );

  const url = await storage.presignDownload({
    key: target.storageKey,
    fileName: target.fileName,
    contentType: "application/pdf",
    expiresInSeconds: PDF_URL_SECONDS,
  });
  return { url, fileName: target.fileName };
}
