import type { ExportEntry } from "../export/types";

/**
 * Residents' export entries (spec subscriptions-part-2). The ID number itself is never stored
 * (N6), only its type and last 4 characters. A document's bytes are not exported (TD101), only
 * its record; the storage key is internal and omitted.
 */
export const RESIDENTS_EXPORT: readonly ExportEntry[] = [
  {
    table: "residents",
    file: "residents.csv",
    columns: [
      "id",
      "org_id",
      "user_id",
      "full_name",
      "name_normalized",
      "email",
      "phone_e164",
      "emergency_name",
      "emergency_phone_e164",
      "emergency_relation",
      "id_doc_type",
      "id_doc_last4",
      "preferred_property_id",
      "notes",
      "status",
      "onboarding_status",
      "onboarding_step",
      "rules_ack_at",
      "verification_status",
      "verification_reason",
      "created_at",
      "updated_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [
      "user_id",
      "full_name",
      "name_normalized",
      "email",
      "phone_e164",
      "emergency_name",
      "emergency_phone_e164",
      "emergency_relation",
      "id_doc_last4",
      "notes",
      "verification_reason",
    ],
    purge: {
      kind: "anonymise",
      set: {
        user_id: null,
        full_name: "Deleted resident",
        name_normalized: "deleted resident",
        email: null,
        // Passes `residents_phone_e164`.
        phone_e164: "+910000000000",
        emergency_name: null,
        emergency_phone_e164: null,
        emergency_relation: null,
        id_doc_last4: null,
        notes: null,
        verification_reason: null,
      },
    },
  },
  {
    table: "documents",
    file: "documents.csv",
    columns: [
      "id",
      "org_id",
      "owner_type",
      "owner_id",
      "kind",
      "file_name",
      "content_type",
      "size_bytes",
      "status",
      "uploaded_by",
      "created_at",
      "uploaded_at",
    ],
    omit: {
      storage_key: "Internal location of the file: never exported, and meaningless after purge.",
    },
    orderBy: ["id"],
    personal: ["file_name"],
    purge: { kind: "anonymise", set: { file_name: "Deleted file" } },
  },
];
