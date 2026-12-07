import { ALLOCATION_EXPORT } from "../allocation/export";
import { AUDIT_EXPORT } from "../audit/export";
import { BILLING_EXPORT, BILLING_EXPORT_EXCLUDED } from "../billing/export";
import { COMMUNICATIONS_EXPORT } from "../communications/export";
import { EXPENSES_EXPORT } from "../expenses/export";
import { IDENTITY_EXPORT } from "../identity/export";
import { IMPORTS_EXPORT } from "../imports/export";
import { INVENTORY_EXPORT } from "../inventory/export";
import { LEDGER_EXPORT } from "../ledger/export";
import { MAINTENANCE_EXPORT } from "../maintenance/export";
import { PAYMENTS_EXPORT, PAYMENTS_EXPORT_EXCLUDED } from "../payments/export";
import { RESIDENTS_EXPORT } from "../residents/export";
import { SETTLEMENT_EXPORT } from "../settlement/export";
import { SUBSCRIPTIONS_EXPORT } from "../subscriptions/export";
import { SUPPORT_EXPORT } from "../support/export";
import type { ExportEntry, ExportExcluded } from "./types";

export type { ExportEntry, ExportExcluded, PurgeRule, SelectEntry, TableEntry } from "./types";

/*
 * Every tenant table, classified once in its own module (ADR-024). A feature that adds a tenant
 * table adds `src/server/<module>/export.ts` and one line at the end of this array; the
 * catalogue test (`tests/db/export-registry.test.ts`) fails until it does. The order of the
 * lines is the order of the files in the archive.
 */
export const EXPORT_REGISTRY: readonly ExportEntry[] = [
  ...IDENTITY_EXPORT,
  ...AUDIT_EXPORT,
  ...INVENTORY_EXPORT,
  ...RESIDENTS_EXPORT,
  ...SUBSCRIPTIONS_EXPORT,
  ...SUPPORT_EXPORT,
  ...ALLOCATION_EXPORT,
  ...MAINTENANCE_EXPORT,
  ...BILLING_EXPORT,
  ...LEDGER_EXPORT,
  ...COMMUNICATIONS_EXPORT,
  ...PAYMENTS_EXPORT,
  ...EXPENSES_EXPORT,
  ...SETTLEMENT_EXPORT,
  ...IMPORTS_EXPORT,
  // Append your module's line at the end (one line per module).
];

/** Tenant tables that are not exported, each with the reason (never empty). */
export const EXPORT_EXCLUDED: ExportExcluded = {
  org_exports:
    "The export's own bookkeeping and storage keys: it describes archives, not the organisation's records.",
  ...BILLING_EXPORT_EXCLUDED,
  ...PAYMENTS_EXPORT_EXCLUDED,
  // dashboard-and-reports
  report_exports:
    "Generated files about the organisation's records, not records: the export's bookkeeping and storage key.",
  // Append your table at the end.
};
