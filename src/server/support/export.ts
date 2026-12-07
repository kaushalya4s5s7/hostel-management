import type { ExportEntry } from "../export/types";

/** Support's export entries: the cases the organisation opened and the access it granted. */
export const SUPPORT_EXPORT: readonly ExportEntry[] = [
  {
    table: "support_cases",
    file: "support_cases.csv",
    columns: ["id", "org_id", "subject", "status", "opened_by", "created_at", "updated_at"],
    omit: {},
    orderBy: ["id"],
    personal: ["subject"],
    purge: { kind: "anonymise", set: { subject: "Deleted" } },
  },
  {
    table: "support_messages",
    file: "support_messages.csv",
    columns: ["id", "org_id", "case_id", "author_user_id", "author_kind", "body", "created_at"],
    omit: {},
    orderBy: ["id"],
    personal: ["body"],
    purge: { kind: "anonymise", set: { body: "Deleted" } },
  },
  {
    table: "support_access_grants",
    file: "support_access_grants.csv",
    columns: [
      "id",
      "org_id",
      "operator_user_id",
      "granted_by",
      "reason",
      "expires_at",
      "revoked_at",
      "last_audited_at",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: ["reason"],
    purge: { kind: "anonymise", set: { reason: "Deleted" } },
  },
];
