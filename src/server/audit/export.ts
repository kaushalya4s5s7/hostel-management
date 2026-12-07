import type { ExportEntry } from "../export/types";

/** The audit trail's export entry: exported whole, kept at purge. */
export const AUDIT_EXPORT: readonly ExportEntry[] = [
  {
    table: "audit_log",
    file: "audit_log.csv",
    columns: [
      "id",
      "org_id",
      "actor_user_id",
      "actor_role",
      "action",
      "entity_type",
      "entity_id",
      "property_id",
      "reason",
      "before",
      "after",
      "request_id",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Append-only (invariant 6): database triggers refuse UPDATE and DELETE. Its reason and " +
        "snapshot free text is a recorded limit (KD100).",
    },
  },
];
