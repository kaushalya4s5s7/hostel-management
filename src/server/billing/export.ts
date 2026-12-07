import type { ExportEntry, ExportExcluded } from "../export/types";

/**
 * Billing's export entries (spec subscriptions-part-2). Issued invoices and their lines are
 * immutable (invariant 3: database triggers refuse UPDATE and DELETE), so purge keeps them; the
 * free text they hold is a recorded limit (KD102). Retry keys are internal and never exported.
 * `jobs` and `invoice_sequences` are in `BILLING_EXPORT_EXCLUDED`.
 */
export const BILLING_EXPORT: readonly ExportEntry[] = [
  {
    table: "billing_settings",
    file: "billing_settings.csv",
    columns: ["property_id", "org_id", "cycle_start_month", "updated_by", "updated_at"],
    omit: {},
    orderBy: ["property_id"],
    personal: [],
    purge: {
      kind: "retain",
      reason: "Configuration only (a month number per property): it holds no personal data.",
    },
  },
  {
    table: "cycle_runs",
    file: "cycle_runs.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "period_start",
      "status",
      "pass",
      "cursor_resident_id",
      "residents_examined",
      "invoices_issued",
      "credits_issued",
      "total_paise",
      "last_error",
      "started_by",
      "started_role",
      "created_at",
      "finished_at",
    ],
    omit: {
      job_id: "Points at an outbox job, and jobs are not exported: a dangling internal id.",
    },
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Statutory run record behind the cycle invoices (invariant 3): counts and totals, no " +
        "personal text.",
    },
  },
  {
    table: "invoices",
    file: "invoices.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "resident_id",
      "stay_id",
      "number",
      "kind",
      "period_start",
      "issue_date",
      "due_date",
      "status",
      "total_paise",
      "snapshot",
      "late_fee_paise",
      "late_fee_from",
      "adjusts_invoice_id",
      "adjustment_reason",
      "cycle_run_id",
      "created_by",
      "created_role",
      "voided_at",
      "voided_by",
      "void_reason",
      "pdf_stored_at",
      "void_pdf_stored_at",
      "created_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["snapshot", "void_reason"],
    purge: {
      kind: "retain",
      reason:
        "An issued invoice never changes (invariant 3): a database trigger refuses UPDATE of " +
        "its content and DELETE. The resident's name in the snapshot and the void reason are " +
        "a recorded limit (KD102).",
    },
  },
  {
    table: "invoice_lines",
    file: "invoice_lines.csv",
    columns: [
      "id",
      "org_id",
      "invoice_id",
      "kind",
      "description",
      "amount_paise",
      "stay_id",
      "stay_charge_id",
      "period_from",
      "period_to",
      "capped",
      "position",
    ],
    omit: {},
    orderBy: ["id"],
    personal: ["description"],
    purge: {
      kind: "retain",
      reason:
        "Append-only (invariants 2 and 3): the privilege is revoked and triggers refuse UPDATE " +
        "and DELETE. Line descriptions are a recorded limit (KD102).",
    },
  },
  {
    table: "invoice_corrections",
    file: "invoice_corrections.csv",
    columns: [
      "id",
      "org_id",
      "invoice_id",
      "kind",
      "line_kind",
      "amount_paise",
      "reason",
      "status",
      "requested_by",
      "requested_role",
      "decided_by",
      "decided_at",
      "decision_note",
      "result_invoice_id",
      "created_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["reason", "decision_note"],
    // Pass `invoice_corrections_reason_length` (1 or more characters).
    purge: {
      kind: "anonymise",
      set: { reason: "Deleted", decision_note: null },
    },
  },
  {
    table: "charge_templates",
    file: "charge_templates.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "name",
      "kind",
      "monthly_paise",
      "archived_at",
      "created_by",
      "created_at",
      "updated_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "The organisation's own price list (a name such as 'Laundry' and an amount): no " +
        "personal data.",
    },
  },
  {
    table: "stay_charges",
    file: "stay_charges.csv",
    columns: [
      "id",
      "org_id",
      "stay_id",
      "template_id",
      "kind",
      "description",
      "monthly_paise",
      "effective_from",
      "effective_to",
      "ended_by",
      "created_by",
      "created_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["description"],
    // Passes `stay_charges_description_length` (1 or more characters).
    purge: { kind: "anonymise", set: { description: "Deleted" } },
  },
];

/** Billing tenant tables that are not exported, each with the reason. */
export const BILLING_EXPORT_EXCLUDED: ExportExcluded = {
  jobs:
    "The outbox's own bookkeeping (queue state, retry counts, payloads, dedup keys): internal " +
    "plumbing, not the organisation's records.",
  invoice_sequences:
    "A counter (the next invoice number) with no business data: every number already appears " +
    "on invoices.csv, so nothing is lost.",
};
