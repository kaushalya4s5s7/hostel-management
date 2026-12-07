import type { ExportEntry } from "../export/types";

/**
 * Allocation's export entry. Ids, dates and amounts stay after purge; the two free-text
 * reasons are cleared. The idempotency keys are internal and omitted.
 */
export const ALLOCATION_EXPORT: readonly ExportEntry[] = [
  {
    table: "stays",
    file: "stays.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "resident_id",
      "bed_id",
      "kind",
      "status",
      "period",
      "hold_expires_at",
      "monthly_rate_paise",
      "deposit_paise",
      "billing_cycle",
      "billing_start",
      "checked_in_at",
      "rules_ack_at",
      "keys_issued",
      "backdated",
      "previous_stay_id",
      "from_hold_id",
      "transfer_reason",
      "cancel_reason",
      "cancelled_at",
      "cancelled_by",
      "exited_at",
      "exited_by",
      "keys_returned",
      "created_by",
      "created_at",
      "updated_at",
    ],
    omit: {
      idempotency_key: "A retry key: internal, never exported.",
      check_in_key: "A retry key: internal, never exported.",
      exit_idempotency_key: "A retry key: internal, never exported.",
    },
    orderBy: ["id"],
    personal: ["transfer_reason", "cancel_reason"],
    purge: { kind: "anonymise", set: { transfer_reason: null, cancel_reason: null } },
  },
];
