import type { ExportEntry } from "../export/types";

/**
 * The ledger's export entries (spec subscriptions-part-2). Both tables are append-only
 * (invariant 2: privileges revoked and triggers refuse UPDATE and DELETE), so purge keeps them.
 * The memo's free text is a recorded limit (KD102).
 */
export const LEDGER_EXPORT: readonly ExportEntry[] = [
  {
    table: "ledger_transactions",
    file: "ledger_transactions.csv",
    columns: [
      "id",
      "org_id",
      "resident_id",
      "type",
      "source_type",
      "source_id",
      "reverses_transaction_id",
      "memo",
      "created_by",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: ["memo"],
    purge: {
      kind: "retain",
      reason:
        "Append-only (invariant 2): the privilege is revoked and triggers refuse UPDATE and " +
        "DELETE. The memo free text is a recorded limit (KD102).",
    },
  },
  {
    table: "ledger_entries",
    file: "ledger_entries.csv",
    columns: ["id", "org_id", "transaction_id", "resident_id", "account", "amount_paise"],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Append-only (invariant 2): the privilege is revoked and triggers refuse UPDATE and " +
        "DELETE. Amounts and accounts only, no personal text.",
    },
  },
];
