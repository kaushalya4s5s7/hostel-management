import type { ExportEntry } from "../export/types";

/**
 * Checkout's export entries (ADR-024). Notices are statutory-style records ("the original notice
 * is preserved", F10.3): a database trigger refuses any change to them, so purge retains them.
 * Their free text (reason, withdrawal reason, the original snapshot) is a recorded limit (KD120).
 */
export const SETTLEMENT_EXPORT: readonly ExportEntry[] = [
  {
    table: "notices",
    file: "notices.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "stay_id",
      "resident_id",
      "submitted_at",
      "submitted_by",
      "submitted_role",
      "intended_exit_date",
      "computed_exit_date",
      "reason",
      "original",
      "status",
      "withdrawn_at",
      "withdrawn_by",
      "withdrawal_reason",
      "completed_at",
      "created_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["reason", "withdrawal_reason"],
    purge: {
      kind: "retain",
      reason:
        "Immutable (F10.3): a trigger refuses changes to the original notice and any delete, so " +
        "it can't be rewritten. Its reason free text is a recorded limit (KD120).",
    },
  },
  {
    table: "settlements",
    file: "settlements.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "stay_id",
      "resident_id",
      "status",
      "inspection_items",
      "inspection_notes",
      "inspected_by",
      "inspected_at",
      "submitted_by",
      "submitted_role",
      "submitted_at",
      "submission_count",
      "dispute_reason",
      "disputed_at",
      "dispute_response",
      "return_reason",
      "deposit_held_paise",
      "deductions_paise",
      "dues_offset_paise",
      "credit_due_paise",
      "refundable_paise",
      "remaining_dues_paise",
      "approved_by",
      "approved_at",
      "ledger_transaction_id",
      "created_by",
      "created_at",
      "updated_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [
      "inspection_items",
      "inspection_notes",
      "dispute_reason",
      "dispute_response",
      "return_reason",
    ],
    purge: {
      kind: "retain",
      reason:
        "Financial record: once approved its figures and approval never change (trigger) and it " +
        "is never deleted. Its free text is a recorded limit (KD120).",
    },
  },
  {
    table: "settlement_deductions",
    file: "settlement_deductions.csv",
    columns: [
      "id",
      "org_id",
      "settlement_id",
      "category",
      "description",
      "amount_paise",
      "evidence_document_id",
      "position",
    ],
    omit: {},
    orderBy: ["id"],
    personal: ["description"],
    purge: {
      kind: "retain",
      reason:
        "Itemised financial record: frozen once the settlement is submitted (trigger). The " +
        "description free text is a recorded limit (KD120).",
    },
  },
  {
    table: "refunds",
    file: "refunds.csv",
    columns: [
      "id",
      "org_id",
      "settlement_id",
      "amount_paise",
      "method",
      "reference",
      "paid_on",
      "recorded_by",
      "recorded_role",
      "recorded_at",
      "ledger_transaction_id",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["reference"],
    purge: {
      kind: "retain",
      reason:
        "Financial record: a refund is never changed or deleted (trigger and grants). Its " +
        "payment reference is a recorded limit (KD120).",
    },
  },
];
