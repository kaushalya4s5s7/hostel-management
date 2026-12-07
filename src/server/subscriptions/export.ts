import type { ExportEntry } from "../export/types";

/** The subscription row's export entry; nothing in it is personal. */
export const SUBSCRIPTIONS_EXPORT: readonly ExportEntry[] = [
  {
    table: "subscriptions",
    file: "subscriptions.csv",
    columns: [
      "id",
      "org_id",
      "plan_id",
      "status",
      "trial_ends_at",
      "current_period_end",
      "created_at",
      "updated_at",
      "closed_at",
      "closed_by",
      "purge_after",
      "status_before_closure",
      "purged_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: { kind: "anonymise", set: {} },
  },
];
