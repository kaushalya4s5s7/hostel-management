import type { ExportEntry } from "../export/types";

/**
 * Maintenance's export entries. A ticket's and a task's text is free text a person wrote, so
 * purge replaces it; the timeline (`ticket_events`) is append-only and stays.
 */
export const MAINTENANCE_EXPORT: readonly ExportEntry[] = [
  {
    table: "tickets",
    file: "tickets.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "room_id",
      "bed_id",
      "resident_id",
      "raised_by_user_id",
      "raised_by_role",
      "category",
      "priority",
      "status",
      "title",
      "description",
      "location_note",
      "assignee_membership_id",
      "team",
      "resolved_at",
      "closed_at",
      "created_at",
      "updated_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["title", "description", "location_note"],
    // Pass `tickets_title_length` and `tickets_description_length` (1 or more characters).
    purge: {
      kind: "anonymise",
      set: { title: "Deleted", description: "Deleted", location_note: null },
    },
  },
  {
    table: "ticket_events",
    file: "ticket_events.csv",
    columns: [
      "id",
      "org_id",
      "ticket_id",
      "type",
      "from_status",
      "to_status",
      "note",
      "actor_user_id",
      "actor_role",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "Append-only (F12.2): database triggers refuse UPDATE and DELETE, so closure history " +
        "can't be rewritten. Its note free text is a recorded limit (KD100).",
    },
  },
  {
    table: "tasks",
    file: "tasks.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "title",
      "details",
      "assignee_membership_id",
      "due_on",
      "status",
      "ticket_id",
      "created_by_user_id",
      "completed_at",
      "created_at",
      "updated_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["title", "details"],
    purge: { kind: "anonymise", set: { title: "Deleted", details: null } },
  },
];
