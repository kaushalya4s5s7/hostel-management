---
type: ticket
id: billing-06
feature: billing
status: ready-for-agent
spec: docs/specs/billing.md
depends_on: [billing-05]
acs: [AC20, AC21]
---

# 06 Invoice PDF and the resident's invoices (F7.3, FR-15)

Staff and residents download an invoice as a private PDF rendered from its snapshot, and the
resident sees their own invoices in the portal.

## Steps
- **Dependency:** `@react-pdf/renderer` (ADR-016, accepted). Explain it to the human before
  `pnpm add` (user methodology). Check its Node 24 and Next 16.5 server use, and add
  `serverExternalPackages` in `next.config.ts` only if the build needs it. Read
  `node_modules/next/dist/docs/` first.
- **Storage:** `FileStorage.putObject({key, body, contentType})` in `types.ts`, `s3.ts`
  (`PutObjectCommand`, SSE as the bucket default) and `local.ts`. Unit test in
  `src/server/files/storage.test.ts`. The compute role already signs presigned POSTs to the
  bucket. Confirm `s3:PutObject` covers a server-side put (note it for the coordinator).
- **Render** (`src/server/billing/pdf.tsx`):
  - `renderInvoicePdf(snapshot, {void})` from the snapshot only;
  - A4, organisation and property header, the resident, number, kind, dates, the lines with
    their periods, the total, the late-fee note, "Adjusts INV-…", and a VOID mark;
  - `creationDate` fixed to the issue time;
  - "Rs." or a bundled ₹-capable font under `src/server/billing/fonts/` with its licence noted.
- **Service** `invoicePdfUrl(ctx, invoiceId)`:
  - `authorize(ledger.view)` on the invoice's property (◐ own for a resident);
  - the key is `org/<orgId>/<invoiceId>`, or `org/<orgId>/<voidCorrectionId>` for void;
  - if the PDF isn't stored yet: render, `putObject`, then `UPDATE … SET pdf_stored_at = now()
    WHERE … IS NULL`;
  - then `presignDownload` (60 s, attachment `INV-000123.pdf`, `application/pdf`). Two first
    calls write the same key, so there is no orphan.
- **Route** `src/app/api/invoices/[invoiceId]/pdf/route.ts`: `GET ?org=<slug>`; staff through
  `getCtx`, a resident through the portal context (as `/api/ticket-photos`); 302, or one
  identical 404 for every refusal (signed out included).
- **Portal:**
  - `listOwnInvoices`, `getOwnInvoice` (resident ◐);
  - `/portal/invoices` (cards: number, period, total, amount due, status, due date; empty
    state) and `/portal/invoices/[invoiceId]` (lines, adjustments, "Download PDF");
  - append "Invoices" to `PORTAL_NAV`;
  - staff invoice page and resident panel: "Download PDF" links to the route.
- **Tests:**
  - `tests/db/billing-pdf.test.ts` (AC20): call the route handler with a signed-in staff
    session and a resident session (helpers from the ticket-photos tests); assert 302, the
    presigned URL's attachment name, `%PDF` from the local backend, stored once with two
    concurrent first calls, the second call not rendering again (spy), a different object for
    a void invoice, and the same 404 body for each refusal in the spec;
  - `tests/db/billing-portal.test.ts` (AC21).

## Notes
- **Shared files:** `src/server/files/types.ts`, `s3.ts`, `local.ts`. Subscriptions part 2
  adds `FileStorage.writeObject(key, contentType)` (a streaming writer) in parallel:
  - if it has merged when this ticket starts, use `writeObject` and add no method;
  - otherwise add `putObject` as one method each, and the coordinator keeps one definition
    at merge (`putObject` can be a thin wrapper over `writeObject`).
- **Other shared files:** `next.config.ts` (only if needed), `nav-items.ts` (`PORTAL_NAV`
  append), `package.json` / `pnpm-lock.yaml`.
- No migration: the PDF columns exist since 0033.
- The download is not audited (not an identity document). Logs never carry the resident's
  name.
