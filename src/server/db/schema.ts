import { sql } from "drizzle-orm";
import {
  bigserial,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The tenancy root (doc 04 §4.2). Global table: no `org_id`, no RLS; access to an organisation
 * is decided by membership (feature 1). Columns are added by later migrations, never edited.
 */
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("organizations_slug_format", sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("organizations_name_not_blank", sql`length(btrim(${table.name})) > 0`),
  ],
);

/**
 * The audit trail (doc 04 §4.2.9, N7): one row per mutation, written in the same transaction.
 * Tenant table: RLS enabled + forced (migration 0002). Append-only (ticket foundation-07).
 * Actor ids are text because auth user ids are (feature 1); property_id gets its foreign key
 * when `properties` exists (feature 2).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    actorUserId: text("actor_user_id"),
    actorRole: text("actor_role"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    propertyId: uuid("property_id"),
    reason: text("reason"),
    before: jsonb("before"),
    after: jsonb("after"),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_log_org_entity_idx").on(
      table.orgId,
      table.entityType,
      table.entityId,
      table.createdAt,
    ),
    index("audit_log_org_created_idx").on(table.orgId, table.createdAt),
  ],
);

/**
 * Mail kept instead of sent when `MAIL_BACKEND=capture` (development and test), read at
 * `/dev/mailbox` (ADR-021, AC17). Global table on purpose: no `org_id`, no RLS; the mailbox
 * is a developer tool that returns 404 in production. Demo-organisation mail lands here in
 * every environment, so it is never delivered.
 */
export const capturedMail = pgTable(
  "captured_mail",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    kind: text("kind").notNull(),
    textBody: text("text_body").notNull(),
    htmlBody: text("html_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("captured_mail_created_idx").on(table.createdAt)],
);
