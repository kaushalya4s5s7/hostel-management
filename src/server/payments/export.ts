import type { ExportEntry, ExportExcluded } from "../export/types";

/**
 * Payments' export entries (spec payments-and-ledger, AC26; ADR-024). A payment is a statutory
 * financial record (invariants 2 and 4: the database refuses DELETE and rewrites), so purge keeps
 * it. Its free text (reference, notes, the receipt snapshot with the resident's name) is a
 * recorded limit joining KD102. Retry keys, checkout URLs and storage keys are internal and never
 * exported. `receipt_sequences` is a counter, in `PAYMENTS_EXPORT_EXCLUDED`.
 */
export const PAYMENTS_EXPORT: readonly ExportEntry[] = [
  {
    table: "payments",
    file: "payments.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "resident_id",
      "method",
      "provider",
      "provider_order_id",
      "provider_payment_id",
      "status",
      "amount_paise",
      "received_on",
      "requested_invoice_ids",
      "expires_at",
      "failure_code",
      "reference",
      "note",
      "proof_document_id",
      "proof_status",
      "review_note",
      "reviewed_by",
      "reviewed_at",
      "receipt_number",
      "snapshot",
      "ledger_transaction_id",
      "reversed_at",
      "reversed_by",
      "reverse_reason",
      "pdf_stored_at",
      "reversed_pdf_stored_at",
      "recorded_by",
      "created_at",
    ],
    omit: {
      idempotency_key: "A retry key: internal, never exported.",
      checkout_url: "A provider's hosted page address: internal and short-lived.",
    },
    orderBy: ["id"],
    personal: ["reference", "note", "review_note", "snapshot", "reverse_reason"],
    purge: {
      kind: "retain",
      reason:
        "A payment is a statutory financial record (invariants 2 and 4): a database trigger " +
        "refuses DELETE and any rewrite. The reference, notes and the resident's name in the " +
        "receipt snapshot are a recorded limit (KD102).",
    },
  },
  {
    table: "payment_allocations",
    file: "payment_allocations.csv",
    columns: [
      "id",
      "org_id",
      "payment_id",
      "settlement_id",
      "invoice_id",
      "amount_paise",
      "created_at",
      "released_at",
      "released_by",
      "release_reason",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Statutory: which payment paid which invoice (invariant 4). Never deleted; a release " +
        "marks the row. The release reason is a fixed code, not personal text.",
    },
  },
  {
    table: "payment_events",
    file: "payment_events.csv",
    columns: [
      "id",
      "org_id",
      "provider",
      "event_id",
      "kind",
      "payment_id",
      "provider_payment_id",
      "amount_paise",
      "body_sha256",
      "outcome",
      "error_code",
      "received_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "An append-only log of verified provider events (database privileges and triggers refuse " +
        "UPDATE and DELETE). It holds parsed ids and a body hash, no payload and no personal data.",
    },
  },
  {
    table: "provider_settlements",
    file: "provider_settlements.csv",
    columns: [
      "id",
      "org_id",
      "provider",
      "settlement_ref",
      "provider_payment_id",
      "gross_paise",
      "fee_paise",
      "tax_paise",
      "net_paise",
      "settled_on",
      "notes_org",
      "matched_payment_id",
      "matched_by",
      "matched_at",
      "fee_transaction_id",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Statutory: the provider's payout rows behind the fee postings. Amounts and provider ids " +
        "only; the match fields are set once and the table is never deleted from.",
    },
  },
];

export const PAYMENTS_EXPORT_EXCLUDED: ExportExcluded = {
  receipt_sequences: "A counter (the next receipt number): it holds no record of its own.",
};
