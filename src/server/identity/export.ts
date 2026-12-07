import type { ExportEntry } from "../export/types";

/** Identity's export entries (spec subscriptions-part-2): access rows, invitations, people. */
export const IDENTITY_EXPORT: readonly ExportEntry[] = [
  {
    table: "memberships",
    file: "memberships.csv",
    columns: [
      "id",
      "org_id",
      "user_id",
      "role",
      "all_properties",
      "status",
      "revoked_at",
      "created_at",
    ],
    omit: {},
    orderBy: ["id"],
    personal: [],
    // Purge revokes every membership itself; the row holds no personal data (user_id is a
    // reference to the global account, KD100).
    purge: { kind: "anonymise", set: {} },
  },
  {
    table: "membership_properties",
    file: "membership_properties.csv",
    columns: ["org_id", "membership_id", "property_id"],
    omit: {},
    orderBy: ["membership_id", "property_id"],
    personal: [],
    purge: { kind: "anonymise", set: {} },
  },
  {
    table: "invitations",
    file: "invitations.csv",
    columns: [
      "id",
      "org_id",
      "email",
      "role",
      "all_properties",
      "property_ids",
      "resident_id",
      "invited_by",
      "expires_at",
      "accepted_at",
      "revoked_at",
      "created_at",
    ],
    omit: { token_hash: "A secret: only its hash is stored, and it must not leave the system." },
    orderBy: ["id"],
    personal: ["email"],
    // Purge revokes pending invitations first (so the pending-unique index never sees the
    // placeholder twice), then this replacement applies to every row.
    purge: { kind: "anonymise", set: { email: "deleted@deleted.invalid" } },
  },
  {
    // The people behind the memberships: the global `user` table read through this
    // organisation's own membership rows (RLS shows only them).
    select: `select u.id as id, u.name as name, u.email as email
               from "user" u
              where exists (select 1 from memberships m where m.user_id = u.id)`,
    file: "people.csv",
    columns: ["id", "name", "email"],
    omit: {},
    orderBy: ["id"],
    personal: ["name", "email"],
    purge: {
      kind: "retain",
      reason: "Global accounts belong to the person, who may use other organisations (KD100).",
    },
  },
];
