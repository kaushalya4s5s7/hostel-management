import type { ExportEntry } from "../export/types";

/**
 * Expenses' export entry (ADR-024). The vendor and the free-text description are personal data;
 * purge replaces them (`Removed`, NULL) and the immutability trigger allows exactly that
 * replacement. Amounts, dates, categories and the void record stay. The idempotency key is a
 * retry key: internal, never exported.
 */
export const EXPENSES_EXPORT: readonly ExportEntry[] = [
  {
    table: "expenses",
    file: "expenses.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "category",
      "vendor",
      "description",
      "amount_paise",
      "spent_on",
      "mode",
      "receipt_document_id",
      "recorded_by",
      "created_at",
      "voided_at",
      "voided_by",
      "void_reason",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["vendor", "description"],
    // Pass `expenses_vendor_length` (1 or more characters).
    purge: { kind: "anonymise", set: { vendor: "Removed", description: null } },
  },
];
