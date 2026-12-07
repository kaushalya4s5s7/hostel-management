import type { ExportEntry } from "../export/types";

/**
 * Communications' export entries (spec subscriptions-part-2). The database lets the application
 * UPDATE only `email_deliveries` and `notification_preferences` rows (and `notifications.read_at`),
 * so only the delivery log can be anonymised; announcements and notifications keep their text
 * (KD103). A delivery stores the address masked only (`to_masked`), never in full.
 */
export const COMMUNICATIONS_EXPORT: readonly ExportEntry[] = [
  {
    table: "announcements",
    file: "announcements.csv",
    columns: [
      "id",
      "org_id",
      "title",
      "body",
      "urgent",
      "audience_roles",
      "published_by_user_id",
      "published_by_role",
      "staff_count",
      "resident_count",
      "recipient_count",
      "created_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["title", "body"],
    purge: {
      kind: "retain",
      reason:
        "Immutable once published: the UPDATE privilege is revoked, so purge cannot rewrite " +
        "the text. A name typed into a title or body is a recorded limit (KD103).",
    },
  },
  {
    table: "announcement_properties",
    file: "announcement_properties.csv",
    columns: ["org_id", "announcement_id", "property_id"],
    omit: {},
    orderBy: ["announcement_id", "property_id"],
    personal: [],
    purge: {
      kind: "retain",
      reason: "Append-only links between an announcement and a property: no personal data.",
    },
  },
  {
    table: "notifications",
    file: "notifications.csv",
    columns: [
      "id",
      "org_id",
      "user_id",
      "kind",
      "title",
      "body",
      "link",
      "announcement_id",
      "read_at",
      "created_at",
    ],
    omit: { dedup_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["title", "body"],
    purge: {
      kind: "retain",
      reason:
        "The UPDATE privilege covers `read_at` only, so purge cannot rewrite the text. A name " +
        "in a title or body is a recorded limit (KD103).",
    },
  },
  {
    table: "email_deliveries",
    file: "email_deliveries.csv",
    columns: [
      "id",
      "org_id",
      "source_type",
      "source_id",
      "user_id",
      "to_masked",
      "kind",
      "status",
      "attempts",
      "last_attempt_at",
      "sent_at",
      "error_code",
      "created_at",
      "updated_at",
    ],
    omit: {
      locked_until: "A worker's lease: internal queue state.",
      provider_message_id: "The mail provider's internal id: not the organisation's data.",
      dedup_key: "A retry key: internal, never exported.",
    },
    orderBy: ["id"],
    personal: ["to_masked"],
    // `to_masked` has no check constraint; the full address is never stored.
    purge: { kind: "anonymise", set: { to_masked: "deleted" } },
  },
  {
    table: "notification_preferences",
    file: "notification_preferences.csv",
    columns: ["org_id", "user_id", "kind", "channel", "enabled", "updated_at"],
    omit: {},
    orderBy: ["user_id", "org_id", "kind", "channel"],
    personal: [],
    purge: {
      kind: "retain",
      reason:
        "On/off switches per user, kind and channel (the user id is part of the primary key): " +
        "no personal text.",
    },
  },
  // communications part 2
  {
    table: "scheduled_announcements",
    file: "scheduled_announcements.csv",
    columns: [
      "id",
      "org_id",
      "property_ids",
      "audience_roles",
      "title",
      "body",
      "urgent",
      "publish_at",
      "status",
      "failure_code",
      "announcement_id",
      "created_by_user_id",
      "created_by_role",
      "cancelled_by_user_id",
      "cancelled_at",
      "created_at",
      "updated_at",
    ],
    omit: { idempotency_key: "A retry key: internal, never exported." },
    orderBy: ["id"],
    personal: ["title", "body"],
    // The database lets the purge overwrite the text with exactly this placeholder, nothing else.
    purge: { kind: "anonymise", set: { title: "Removed", body: "Removed" } },
  },
];
