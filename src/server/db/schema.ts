import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
