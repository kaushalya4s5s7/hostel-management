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
];
