import { relations, sql, type SQL } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/*
 * The words a check constraint allows. Kept here rather than imported because the drift check
 * compiles a copy of this file on its own (tests/harness/drift-check.test.ts); schema.test.ts
 * pins them to src/lib/roles.ts, which the rest of the code uses.
 */
export const ORG_ROLE_VALUES = [
  "owner",
  "admin",
  "warden",
  "accountant",
  "maintenance",
  "resident",
] as const;
export const PLATFORM_ROLE_VALUES = ["platform_admin", "support_operator"] as const;
export const MEMBERSHIP_STATUS_VALUES = ["active", "revoked"] as const;
export const PROPERTY_MODE_VALUES = ["pg", "hostel", "coliving"] as const;
export const PROPERTY_STATUS_VALUES = ["active", "archived"] as const;
export const BED_CONDITION_VALUES = ["ready", "cleaning", "maintenance", "blocked"] as const;
// --- track A (residents) ---
export const ID_DOC_TYPE_VALUES = [
  "none",
  "passport",
  "driving_licence",
  "voter_id",
  "pan",
  "other",
] as const;
export const RESIDENT_STATUS_VALUES = ["prospect", "active", "notice", "checked_out"] as const;
export const ONBOARDING_STATUS_VALUES = [
  "not_invited",
  "invited",
  "in_progress",
  "submitted",
] as const;
export const VERIFICATION_STATUS_VALUES = ["pending", "verified", "rejected"] as const;
export const DOCUMENT_KIND_VALUES = [
  "id_proof",
  "agreement",
  "photo",
  "receipt",
  "payment_proof",
  "evidence",
] as const;
export const DOCUMENT_STATUS_VALUES = [
  "pending_upload",
  "uploaded",
  "verified",
  "rejected",
] as const;
export const DOCUMENT_CONTENT_TYPE_VALUES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
// --- end track A ---

/** `column in ('a', 'b')` for a check constraint over a fixed list of words. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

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
    // ADR-017/021: the seeded demo organisation; its mail is captured and MFA is not required.
    isDemo: boolean("is_demo").notNull().default(false),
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

/*
 * Better Auth's tables (ADR-004), in the shape its Drizzle adapter expects for the installed
 * version (keys are Better Auth's field names). Global tables: a user may belong to several
 * organisations (ADR-005), so none has `org_id` and none has RLS. Emails are stored trimmed
 * and lower-case. `two_factor` and `user.two_factor_enabled` are used from ticket 06 (MFA).
 */
export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    twoFactorEnabled: boolean("two_factor_enabled").default(false),
  },
  (table) => [check("user_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`)],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /**
     * Hard end of a privileged session (sign-in + 12 h); null for others. Set when the session
     * is created; the auth hooks delete the session on its first use after this instant, far the
     * sliding `expires_at` has moved (src/server/identity/auth.ts).
     */
    absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // The role this session acts in when the user holds several (identity-and-access-04).
    // No foreign key: memberships sit behind RLS and are never deleted; getCtx() honours it
    // only if it names one of the user's active memberships in the organisation of the URL.
    activeMembershipId: uuid("active_membership_id"),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    unique("account_provider_account_key").on(table.providerId, table.accountId),
  ],
);

/*
 * Relations for Better Auth's native joins (`advanced.database.joins`): the session lookup on
 * every request is one query (session ⋈ user) instead of two (identity-and-access-04).
 */
export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}));

/** Codes and tokens in flight (email OTPs are stored hashed, with their attempt count). */
export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("two_factor_secret_idx").on(table.secret),
    index("two_factor_user_id_idx").on(table.userId),
    // One authenticator per user (identity-and-access-06): two concurrent enrolments can't
    // leave two rows for the library to pick from.
    unique("two_factor_user_id_unique").on(table.userId),
  ],
);

/** Rate-limit counters in the database, so they hold across compute instances (ADR-004). */
export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * Account-level throttles (doc 02 §2.8): failed sign-ins per account + IP, sign-ups per IP.
 * Better Auth's `rate_limit` keys only on IP + path and prunes by its own windows, so these
 * counters live apart. `key` holds a SHA-256, never an email or address. Global, no RLS.
 */
export const authThrottles = pgTable(
  "auth_throttles",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  },
  (table) => [index("auth_throttles_window_start_idx").on(table.windowStart)],
);

/*
 * Access (doc 04 §4.2.1, ADR-005). `memberships`, `membership_properties` and `invitations`
 * are tenant tables: RLS enabled + forced with the `tenant_isolation` policy (migration 0008).
 */

/** A user's role in one organisation; one row per role (a user may hold several). */
export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    role: text("role", { enum: ORG_ROLE_VALUES }).notNull(),
    allProperties: boolean("all_properties").notNull().default(false),
    status: text("status", { enum: MEMBERSHIP_STATUS_VALUES }).notNull().default("active"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("memberships_org_user_role_key").on(table.orgId, table.userId, table.role),
    // Target of the composite foreign key below: a scope row can't point across organisations.
    unique("memberships_id_org_key").on(table.id, table.orgId),
    index("memberships_user_idx").on(table.userId),
    check("memberships_role_valid", oneOf(table.role, ORG_ROLE_VALUES)),
    check("memberships_status_valid", oneOf(table.status, MEMBERSHIP_STATUS_VALUES)),
    check(
      "memberships_revoked_at_matches_status",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} is not null)`,
    ),
  ],
);

/**
 * Explicit property scope for a membership with `all_properties = false`; none means no
 * property. The composite foreign key to `properties` keeps a scope row inside one organisation.
 */
export const membershipProperties = pgTable(
  "membership_properties",
  {
    orgId: uuid("org_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    propertyId: uuid("property_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.membershipId, table.propertyId] }),
    foreignKey({
      name: "membership_properties_membership_fk",
      columns: [table.membershipId, table.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "membership_properties_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
  ],
);

/** The operator's own staff (feature 13); granted by `pnpm platform:grant` (ADR-021). */
export const platformRoles = pgTable(
  "platform_roles",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: PLATFORM_ROLE_VALUES }).notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.role] }),
    check("platform_roles_role_valid", oneOf(table.role, PLATFORM_ROLE_VALUES)),
  ],
);

/**
 * Single-use, expiring invitations (F14, ADR-004). Only the SHA-256 hash of the token is
 * stored. `property_ids` is the explicit scope when `all_properties` is false (feature 2).
 */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    email: text("email").notNull(),
    role: text("role", { enum: ORG_ROLE_VALUES }).notNull(),
    allProperties: boolean("all_properties").notNull().default(true),
    propertyIds: uuid("property_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    tokenHash: text("token_hash").notNull().unique(),
    // --- track A (residents): a resident invitation points at the resident it onboards ---
    residentId: uuid("resident_id").references((): AnyPgColumn => residents.id),
    // --- end track A ---
    invitedBy: text("invited_by").references(() => user.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("invitations_org_email_idx").on(table.orgId, table.email),
    // One pending invitation per person and role (TD21): a concurrent duplicate re-sends.
    uniqueIndex("invitations_pending_unique")
      .on(table.orgId, table.email, table.role)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    check("invitations_role_valid", oneOf(table.role, ORG_ROLE_VALUES)),
    check("invitations_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`),
    check("invitations_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

/*
 * Properties and inventory (doc 04 §4.2.2, ADR-005). Every table here is a tenant table: RLS
 * enabled + forced with the `tenant_isolation` policy in the same migration as the table.
 */

/** A hostel, PG or co-living building: the unit of scope, policies and billing (F1). */
export const properties = pgTable(
  "properties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    address: text("address").notNull(),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    mode: text("mode", { enum: PROPERTY_MODE_VALUES }).notNull(),
    status: text("status", { enum: PROPERTY_STATUS_VALUES }).notNull().default("active"),
    // Policies (F1.2). Money is integer paise.
    noticeDays: integer("notice_days").notNull().default(30),
    billingDay: integer("billing_day").notNull().default(1),
    graceDays: integer("grace_days").notNull().default(5),
    lateFeePaise: bigint("late_fee_paise", { mode: "number" }).notNull().default(0),
    holdHours: integer("hold_hours").notNull().default(48),
    checkoutRetentionDays: integer("checkout_retention_days").notNull().default(90),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("properties_org_code_key").on(table.orgId, table.code),
    // Target of the composite foreign keys of the tables below: a row can't point across tenants.
    unique("properties_id_org_key").on(table.id, table.orgId),
    check("properties_code_format", sql`${table.code} ~ '^[A-Z0-9-]{2,12}$'`),
    check("properties_mode_valid", oneOf(table.mode, PROPERTY_MODE_VALUES)),
    check("properties_status_valid", oneOf(table.status, PROPERTY_STATUS_VALUES)),
    check("properties_notice_days_valid", sql`${table.noticeDays} >= 0`),
    check("properties_billing_day_valid", sql`${table.billingDay} between 1 and 28`),
    check("properties_grace_days_valid", sql`${table.graceDays} >= 0`),
    check("properties_late_fee_valid", sql`${table.lateFeePaise} >= 0`),
    check("properties_hold_hours_valid", sql`${table.holdHours} >= 0`),
    check("properties_retention_days_valid", sql`${table.checkoutRetentionDays} >= 0`),
    check(
      "properties_archived_at_matches_status",
      sql`(${table.status} = 'archived') = (${table.archivedAt} is not null)`,
    ),
  ],
);

/** A building or wing of a property (optional: a small PG has none). */
export const blocks = pgTable(
  "blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "blocks_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("blocks_property_name_key").on(table.propertyId, table.name),
    unique("blocks_id_property_key").on(table.id, table.propertyId),
    check("blocks_name_not_blank", sql`length(btrim(${table.name})) > 0`),
  ],
);

/** A floor of a property: a label ("Ground") and its level (0, 1, 2 …). */
export const floors = pgTable(
  "floors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    label: text("label").notNull(),
    level: integer("level").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "floors_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("floors_property_label_key").on(table.propertyId, table.label),
    unique("floors_id_property_key").on(table.id, table.propertyId),
    check("floors_label_not_blank", sql`length(btrim(${table.label})) > 0`),
  ],
);

/** A kind of room in a property (capacity, amenities); rates hang off it as rate cards. */
export const roomTypes = pgTable(
  "room_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    name: text("name").notNull(),
    capacity: integer("capacity").notNull(),
    amenities: text("amenities")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "room_types_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("room_types_property_name_key").on(table.propertyId, table.name),
    unique("room_types_id_property_key").on(table.id, table.propertyId),
    unique("room_types_id_org_key").on(table.id, table.orgId),
    check("room_types_name_not_blank", sql`length(btrim(${table.name})) > 0`),
    check("room_types_capacity_valid", sql`${table.capacity} between 1 and 20`),
  ],
);

/** Monthly rent and deposit (paise) of a room type from a date (P33: amounts are never negative). */
export const rateCards = pgTable(
  "rate_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    roomTypeId: uuid("room_type_id").notNull(),
    monthlyPaise: bigint("monthly_paise", { mode: "number" }).notNull(),
    depositPaise: bigint("deposit_paise", { mode: "number" }).notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "rate_cards_room_type_fk",
      columns: [table.roomTypeId, table.orgId],
      foreignColumns: [roomTypes.id, roomTypes.orgId],
    }),
    unique("rate_cards_type_date_key").on(table.roomTypeId, table.effectiveFrom),
    check("rate_cards_monthly_valid", sql`${table.monthlyPaise} >= 0`),
    check("rate_cards_deposit_valid", sql`${table.depositPaise} >= 0`),
  ],
);

/** A room; its block and floor are optional. Never deleted. */
export const rooms = pgTable(
  "rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    blockId: uuid("block_id"),
    floorId: uuid("floor_id"),
    roomTypeId: uuid("room_type_id").notNull(),
    number: text("number").notNull(),
    accessible: boolean("accessible").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "rooms_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    // Same property on both sides: a room can't use another property's block, floor or type.
    foreignKey({
      name: "rooms_block_fk",
      columns: [table.blockId, table.propertyId],
      foreignColumns: [blocks.id, blocks.propertyId],
    }),
    foreignKey({
      name: "rooms_floor_fk",
      columns: [table.floorId, table.propertyId],
      foreignColumns: [floors.id, floors.propertyId],
    }),
    foreignKey({
      name: "rooms_room_type_fk",
      columns: [table.roomTypeId, table.propertyId],
      foreignColumns: [roomTypes.id, roomTypes.propertyId],
    }),
    unique("rooms_property_number_key").on(table.propertyId, table.number),
    unique("rooms_id_property_key").on(table.id, table.propertyId),
    check("rooms_number_not_blank", sql`length(btrim(${table.number})) > 0`),
  ],
);

/**
 * A bed (F2): its physical state is `condition`; occupied and reserved come from stays
 * (feature 4). Archived beds keep their row and their code.
 */
export const beds = pgTable(
  "beds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    roomId: uuid("room_id").notNull(),
    code: text("code").notNull(),
    condition: text("condition", { enum: BED_CONDITION_VALUES }).notNull().default("ready"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "beds_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "beds_room_fk",
      columns: [table.roomId, table.propertyId],
      foreignColumns: [rooms.id, rooms.propertyId],
    }),
    unique("beds_property_code_key").on(table.propertyId, table.code),
    index("beds_org_property_condition_idx").on(table.orgId, table.propertyId, table.condition),
    index("beds_room_idx").on(table.roomId),
    check("beds_code_not_blank", sql`length(btrim(${table.code})) > 0`),
    check("beds_condition_valid", oneOf(table.condition, BED_CONDITION_VALUES)),
  ],
);

// --- track A (residents) -------------------------------------------------------------------
/*
 * Residents and documents (doc 04 §4.2.3, spec residents). Tenant tables: RLS enabled + forced
 * with the `tenant_isolation` policy in the custom migration `residents_rls`. Never a full ID
 * number (N6): only the last 4 characters.
 */

/** A person who lives, or will live, in the organisation's properties. Never deleted. */
export const residents = pgTable(
  "residents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    // Set when the person accepts the invitation (an account in this organisation).
    userId: text("user_id").references(() => user.id),
    fullName: text("full_name").notNull(),
    // Lower case, collapsed spaces, no diacritics: duplicate review (F4.4).
    nameNormalized: text("name_normalized").notNull(),
    email: text("email"),
    phoneE164: text("phone_e164").notNull(),
    emergencyName: text("emergency_name"),
    emergencyPhoneE164: text("emergency_phone_e164"),
    emergencyRelation: text("emergency_relation"),
    idDocType: text("id_doc_type", { enum: ID_DOC_TYPE_VALUES }).notNull().default("none"),
    idDocLast4: text("id_doc_last4"),
    preferredPropertyId: uuid("preferred_property_id"),
    notes: text("notes"),
    status: text("status", { enum: RESIDENT_STATUS_VALUES }).notNull().default("prospect"),
    onboardingStatus: text("onboarding_status", { enum: ONBOARDING_STATUS_VALUES })
      .notNull()
      .default("not_invited"),
    // Steps finished in the self-onboarding wizard (0 to 3): where a resumed session continues.
    onboardingStep: integer("onboarding_step").notNull().default(0),
    rulesAckAt: timestamp("rules_ack_at", { withTimezone: true }),
    verificationStatus: text("verification_status", { enum: VERIFICATION_STATUS_VALUES })
      .notNull()
      .default("pending"),
    verificationReason: text("verification_reason"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "residents_preferred_property_fk",
      columns: [table.preferredPropertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("residents_id_org_key").on(table.id, table.orgId),
    // One resident record per account in an organisation: the claim of a concurrent acceptance.
    uniqueIndex("residents_org_user_key")
      .on(table.orgId, table.userId)
      .where(sql`${table.userId} is not null`),
    index("residents_org_created_idx").on(table.orgId, table.createdAt),
    index("residents_org_property_idx").on(table.orgId, table.preferredPropertyId),
    // Duplicate review inside the organisation (F4.4, doc 04 §4.2.3).
    index("residents_org_phone_idx").on(table.orgId, table.phoneE164),
    index("residents_org_email_idx").on(table.orgId, table.email),
    index("residents_org_name_last4_idx").on(table.orgId, table.nameNormalized, table.idDocLast4),
    check("residents_name_not_blank", sql`length(btrim(${table.fullName})) > 0`),
    check("residents_phone_e164", sql`${table.phoneE164} ~ '^[+][1-9][0-9]{7,14}$'`),
    check(
      "residents_emergency_phone_e164",
      sql`${table.emergencyPhoneE164} is null or ${table.emergencyPhoneE164} ~ '^[+][1-9][0-9]{7,14}$'`,
    ),
    check(
      "residents_email_normalized",
      sql`${table.email} is null or ${table.email} = lower(btrim(${table.email}))`,
    ),
    check("residents_id_last4_length", sql`length(${table.idDocLast4}) <= 4`),
    check("residents_id_doc_type_valid", oneOf(table.idDocType, ID_DOC_TYPE_VALUES)),
    check("residents_status_valid", oneOf(table.status, RESIDENT_STATUS_VALUES)),
    check(
      "residents_onboarding_status_valid",
      oneOf(table.onboardingStatus, ONBOARDING_STATUS_VALUES),
    ),
    check("residents_onboarding_step_valid", sql`${table.onboardingStep} between 0 and 3`),
    check(
      "residents_verification_status_valid",
      oneOf(table.verificationStatus, VERIFICATION_STATUS_VALUES),
    ),
  ],
);

/**
 * A file's record (the bytes live in private storage under `storage_key`, never in the
 * database). Never deleted. `owner_type`/`owner_id` name what it belongs to (now: a resident).
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    ownerType: text("owner_type").notNull(),
    ownerId: uuid("owner_id").notNull(),
    kind: text("kind", { enum: DOCUMENT_KIND_VALUES }).notNull(),
    // `org/<orgId>/<uuid>`: never a file name.
    storageKey: text("storage_key").notNull(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type", { enum: DOCUMENT_CONTENT_TYPE_VALUES }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    status: text("status", { enum: DOCUMENT_STATUS_VALUES }).notNull().default("pending_upload"),
    uploadedBy: text("uploaded_by").references(() => user.id),
    createdAt: createdAt(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
  },
  (table) => [
    unique("documents_storage_key_key").on(table.storageKey),
    index("documents_org_owner_idx").on(table.orgId, table.ownerType, table.ownerId),
    // feature 8 (maintenance): ticket photos are documents owned by a ticket.
    check("documents_owner_type_valid", sql`${table.ownerType} in ('resident', 'ticket')`),
    check("documents_kind_valid", oneOf(table.kind, DOCUMENT_KIND_VALUES)),
    check("documents_status_valid", oneOf(table.status, DOCUMENT_STATUS_VALUES)),
    check("documents_content_type_valid", oneOf(table.contentType, DOCUMENT_CONTENT_TYPE_VALUES)),
    check("documents_size_valid", sql`${table.sizeBytes} between 1 and 5242880`),
    check(
      "documents_storage_key_shape",
      sql`${table.storageKey} ~ '^org/[0-9a-f-]{36}/[0-9a-f-]{36}$'`,
    ),
  ],
);
// --- end track A ---

/* ===== track B: subscriptions-and-support (appended; see docs/plans/PARALLEL.md) ===== */

export const SUBSCRIPTION_STATUS_VALUES = ["trialing", "active", "read_only", "closed"] as const;

/**
 * The seeded plans (PRD §12; doc 04 §4.2.9, F17.1). Global, like `platform_roles`: no `org_id`,
 * no RLS; `app_rw` may only SELECT (custom migration). Amounts are indicative hypotheses.
 */
export const plans = pgTable(
  "plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    maxBeds: integer("max_beds").notNull(),
    maxProperties: integer("max_properties").notNull(),
    indicativePricePaise: integer("indicative_price_paise").notNull(),
    sortOrder: integer("sort_order").notNull(),
  },
  (table) => [
    check("plans_limits_valid", sql`${table.maxBeds} > 0 and ${table.maxProperties} > 0`),
    check("plans_price_valid", sql`${table.indicativePricePaise} >= 0`),
  ],
);

/**
 * One subscription per organisation (F17.1). The row stores the plan and its dates; the status
 * a person sees (grace, read-only) is computed from the Clock (`effectiveStatus`), so no job
 * is needed. `status` is the stored base: grace is never stored.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id),
    status: text("status", { enum: SUBSCRIPTION_STATUS_VALUES }).notNull(),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    /** Null while `active` means no end date (the demo organisation). */
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("subscriptions_org_key").on(table.orgId),
    check("subscriptions_status_valid", oneOf(table.status, SUBSCRIPTION_STATUS_VALUES)),
    check(
      "subscriptions_trial_has_end",
      sql`${table.status} <> 'trialing' or ${table.trialEndsAt} is not null`,
    ),
  ],
);

export const SUPPORT_CASE_STATUS_VALUES = ["open", "waiting_on_customer", "resolved"] as const;
export const SUPPORT_AUTHOR_KIND_VALUES = ["customer", "platform"] as const;

/** A support case an owner or admin opened with the platform team (F17.2). RLS: tenant table. */
export const supportCases = pgTable(
  "support_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    subject: text("subject").notNull(),
    status: text("status", { enum: SUPPORT_CASE_STATUS_VALUES }).notNull().default("open"),
    openedBy: text("opened_by")
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("support_cases_id_org_key").on(table.id, table.orgId),
    index("support_cases_org_updated_idx").on(table.orgId, table.updatedAt),
    check("support_cases_status_valid", oneOf(table.status, SUPPORT_CASE_STATUS_VALUES)),
    check("support_cases_subject_not_blank", sql`length(btrim(${table.subject})) > 0`),
  ],
);

/** One message of a case: plain text, at most 5,000 characters; audited without its body. */
export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    caseId: uuid("case_id").notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    authorKind: text("author_kind", { enum: SUPPORT_AUTHOR_KIND_VALUES }).notNull(),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "support_messages_case_fk",
      columns: [table.caseId, table.orgId],
      foreignColumns: [supportCases.id, supportCases.orgId],
    }),
    index("support_messages_case_idx").on(table.caseId, table.createdAt),
    check("support_messages_author_valid", oneOf(table.authorKind, SUPPORT_AUTHOR_KIND_VALUES)),
    check(
      "support_messages_body_length",
      sql`length(btrim(${table.body})) > 0 and length(${table.body}) <= 5000`,
    ),
  ],
);

/**
 * The owner's time-limited, revocable grant of read-only access to a platform operator (F17.3).
 * At most one unrevoked grant per operator per organisation. `lastAuditedAt` throttles the
 * `support.accessed` audit row to once per hour.
 */
export const supportAccessGrants = pgTable(
  "support_access_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    operatorUserId: text("operator_user_id")
      .notNull()
      .references(() => user.id),
    grantedBy: text("granted_by")
      .notNull()
      .references(() => user.id),
    reason: text("reason").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastAuditedAt: timestamp("last_audited_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("support_access_grants_active_key")
      .on(table.orgId, table.operatorUserId)
      .where(sql`${table.revokedAt} is null`),
    index("support_access_grants_operator_idx").on(table.operatorUserId),
  ],
);

/* ===== feature 4 (allocation): stays (appended; see docs/plans/PARALLEL.md) ===== */

export const STAY_KIND_VALUES = ["hold", "stay"] as const;
export const STAY_STATUS_VALUES = ["active", "ended", "cancelled", "expired"] as const;
export const BILLING_CYCLE_VALUES = ["monthly", "quarterly", "semester", "annual"] as const;

/**
 * A Postgres `daterange`, kept as its text form (`[2026-12-10,)`; the upper bound is exclusive
 * and an open end means "until further notice"). Calendar dates in the property's time zone.
 */
const dateRange = (name: string) =>
  customType<{ data: string; driverData: string }>({ dataType: () => "daterange" })(name);

/**
 * Holds, expected arrivals and occupancy (doc 04 §4.2.4, ADR-007). `kind = 'hold'` reserves a
 * bed until `hold_expires_at`; `kind = 'stay'` with `checked_in_at` null is an expected arrival;
 * with it set, occupancy. Rows are never deleted. The two exclusion constraints (a bed has at
 * most one active row for overlapping dates; a resident at most one active stay), the composite
 * foreign key to the bed's property, and RLS (`tenant_isolation`) live in the custom migration
 * `allocation_stays_constraints`: Drizzle can't express them.
 */
export const stays = pgTable(
  "stays",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    bedId: uuid("bed_id").notNull(),
    kind: text("kind", { enum: STAY_KIND_VALUES }).notNull(),
    status: text("status", { enum: STAY_STATUS_VALUES }).notNull().default("active"),
    // `[start, end)`; end is null while the stay or hold is open-ended.
    period: dateRange("period").notNull(),
    holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
    // The agreed terms, a snapshot (P34); a hold has none.
    monthlyRatePaise: bigint("monthly_rate_paise", { mode: "number" }),
    depositPaise: bigint("deposit_paise", { mode: "number" }),
    billingCycle: text("billing_cycle", { enum: BILLING_CYCLE_VALUES }),
    // What billing (feature 5) reads: the arrival date, set at check-in and never changed.
    billingStart: date("billing_start", { mode: "string" }),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }),
    rulesAckAt: timestamp("rules_ack_at", { withTimezone: true }),
    keysIssued: boolean("keys_issued"),
    backdated: boolean("backdated").notNull().default(false),
    // A transfer's new stay points at the stay it continues; an assignment or transfer at the
    // hold it consumed.
    previousStayId: uuid("previous_stay_id").references((): AnyPgColumn => stays.id),
    fromHoldId: uuid("from_hold_id").references((): AnyPgColumn => stays.id),
    transferReason: text("transfer_reason"),
    cancelReason: text("cancel_reason"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: text("cancelled_by").references(() => user.id),
    // Retries of assign / transfer and of check-in return the first result (ADR-008).
    idempotencyKey: text("idempotency_key"),
    checkInKey: text("check_in_key"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "stays_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "stays_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    uniqueIndex("stays_org_idempotency_key")
      .on(table.orgId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    uniqueIndex("stays_org_check_in_key")
      .on(table.orgId, table.checkInKey)
      .where(sql`${table.checkInKey} is not null`),
    index("stays_org_bed_idx").on(table.orgId, table.bedId),
    index("stays_org_property_status_kind_idx").on(
      table.orgId,
      table.propertyId,
      table.status,
      table.kind,
    ),
    index("stays_org_resident_idx").on(table.orgId, table.residentId),
    check("stays_kind_valid", oneOf(table.kind, STAY_KIND_VALUES)),
    check("stays_status_valid", oneOf(table.status, STAY_STATUS_VALUES)),
    check(
      "stays_billing_cycle_valid",
      sql`${table.billingCycle} is null or ${oneOf(table.billingCycle, BILLING_CYCLE_VALUES)}`,
    ),
    check(
      "stays_hold_has_expiry",
      sql`${table.kind} <> 'hold' or ${table.holdExpiresAt} is not null`,
    ),
    check(
      "stays_amounts_valid",
      sql`(${table.monthlyRatePaise} is null or ${table.monthlyRatePaise} >= 0) and (${table.depositPaise} is null or ${table.depositPaise} >= 0)`,
    ),
    check(
      "stays_stay_has_terms",
      sql`${table.kind} <> 'stay' or (${table.monthlyRatePaise} is not null and ${table.depositPaise} is not null and ${table.billingCycle} is not null)`,
    ),
  ],
);

// feature 8 (maintenance)
/* ===== feature 8: maintenance (appended; see docs/plans/PARALLEL.md) ===== */

/*
 * Tickets and their append-only timeline (doc 04 §4.2.8, spec maintenance). Tenant tables: RLS
 * enabled + forced with `tenant_isolation` in the custom migration `maintenance_rls`, which also
 * makes `ticket_events` append-only. The value lists repeat `src/lib/maintenance.ts`
 * (`src/lib/maintenance.test.ts` pins them together).
 */
export const TICKET_CATEGORY_VALUES = [
  "electrical",
  "plumbing",
  "furniture",
  "appliance",
  "internet",
  "cleaning",
  "pest_control",
  "security",
  "other",
] as const;
export const TICKET_PRIORITY_VALUES = ["low", "normal", "high", "emergency"] as const;
export const TICKET_STATUS_VALUES = [
  "open",
  "assigned",
  "in_progress",
  "resolved",
  "closed",
  "reopened",
] as const;
export const TICKET_TEAM_VALUES = ["maintenance", "warden"] as const;
export const TICKET_EVENT_TYPE_VALUES = [
  "created",
  "assigned",
  "started",
  "resolved",
  "closed",
  "reopened",
  "priority_changed",
  "emergency_routed",
] as const;
export const TASK_STATUS_VALUES = ["open", "done", "cancelled"] as const;

/**
 * A maintenance ticket (F12.1): a problem at a property, optionally a room and a bed, raised by
 * staff or a resident. The row keeps only the current state; the history is `ticket_events`.
 * Never deleted. `idempotency_key` makes a retried create return the first ticket.
 */
export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    roomId: uuid("room_id"),
    bedId: uuid("bed_id").references(() => beds.id),
    residentId: uuid("resident_id"),
    raisedByUserId: text("raised_by_user_id")
      .notNull()
      .references(() => user.id),
    raisedByRole: text("raised_by_role", { enum: ORG_ROLE_VALUES }).notNull(),
    category: text("category", { enum: TICKET_CATEGORY_VALUES }).notNull(),
    priority: text("priority", { enum: TICKET_PRIORITY_VALUES }).notNull().default("normal"),
    status: text("status", { enum: TICKET_STATUS_VALUES }).notNull().default("open"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    locationNote: text("location_note"),
    assigneeMembershipId: uuid("assignee_membership_id"),
    // The assignee's role at assignment: the responsible team (spec Decisions).
    team: text("team", { enum: TICKET_TEAM_VALUES }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "tickets_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    // The room belongs to the ticket's property.
    foreignKey({
      name: "tickets_room_fk",
      columns: [table.roomId, table.propertyId],
      foreignColumns: [rooms.id, rooms.propertyId],
    }),
    foreignKey({
      name: "tickets_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    foreignKey({
      name: "tickets_assignee_fk",
      columns: [table.assigneeMembershipId, table.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    unique("tickets_id_org_key").on(table.id, table.orgId),
    // Target of a task's foreign key: a task and its ticket are in the same property.
    unique("tickets_id_property_key").on(table.id, table.propertyId),
    unique("tickets_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    // doc 04 §4.3: the queue, and the maintenance member's work list (F14 AC).
    index("tickets_queue_idx").on(
      table.orgId,
      table.propertyId,
      table.status,
      table.priority,
      table.createdAt.desc(),
    ),
    index("tickets_assignee_idx").on(table.orgId, table.assigneeMembershipId, table.status),
    index("tickets_resident_idx").on(table.orgId, table.residentId),
    check("tickets_category_valid", oneOf(table.category, TICKET_CATEGORY_VALUES)),
    check("tickets_priority_valid", oneOf(table.priority, TICKET_PRIORITY_VALUES)),
    check("tickets_status_valid", oneOf(table.status, TICKET_STATUS_VALUES)),
    check(
      "tickets_team_valid",
      sql`${table.team} is null or ${oneOf(table.team, TICKET_TEAM_VALUES)}`,
    ),
    check("tickets_raised_by_role_valid", oneOf(table.raisedByRole, ORG_ROLE_VALUES)),
    check("tickets_title_length", sql`length(btrim(${table.title})) between 1 and 120`),
    check(
      "tickets_description_length",
      sql`length(btrim(${table.description})) between 1 and 2000`,
    ),
    check(
      "tickets_location_note_length",
      sql`${table.locationNote} is null or length(${table.locationNote}) <= 200`,
    ),
    // A bed needs its room, and an assignee needs a team.
    check("tickets_bed_has_room", sql`${table.bedId} is null or ${table.roomId} is not null`),
    check(
      "tickets_team_with_assignee",
      sql`(${table.assigneeMembershipId} is null) = (${table.team} is null)`,
    ),
  ],
);

/**
 * One entry of a ticket's timeline: append-only (the custom migration `maintenance_rls` takes
 * UPDATE, DELETE and TRUNCATE from `app_rw` and adds a trigger), so closure history can't be
 * changed (F12.2). `note` is shown to the resident the ticket concerns.
 */
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    ticketId: uuid("ticket_id").notNull(),
    type: text("type", { enum: TICKET_EVENT_TYPE_VALUES }).notNull(),
    fromStatus: text("from_status", { enum: TICKET_STATUS_VALUES }),
    toStatus: text("to_status", { enum: TICKET_STATUS_VALUES }),
    note: text("note"),
    actorUserId: text("actor_user_id").references(() => user.id),
    actorRole: text("actor_role", { enum: ORG_ROLE_VALUES }),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "ticket_events_ticket_fk",
      columns: [table.ticketId, table.orgId],
      foreignColumns: [tickets.id, tickets.orgId],
    }),
    index("ticket_events_ticket_idx").on(table.ticketId, table.id),
    check("ticket_events_type_valid", oneOf(table.type, TICKET_EVENT_TYPE_VALUES)),
    check(
      "ticket_events_from_status_valid",
      sql`${table.fromStatus} is null or ${oneOf(table.fromStatus, TICKET_STATUS_VALUES)}`,
    ),
    check(
      "ticket_events_to_status_valid",
      sql`${table.toStatus} is null or ${oneOf(table.toStatus, TICKET_STATUS_VALUES)}`,
    ),
  ],
);

/**
 * A unit of staff work (F14.1), optionally linked to a ticket of the same property, assigned to
 * a membership whose scope covers the property. `due_on` is a calendar date in the property's
 * time zone; overdue is computed from the Clock, never stored. Never deleted: `cancelled` and
 * `done` keep the row. `idempotency_key` makes a retried create return the first task.
 */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    title: text("title").notNull(),
    details: text("details"),
    assigneeMembershipId: uuid("assignee_membership_id").notNull(),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    status: text("status", { enum: TASK_STATUS_VALUES }).notNull().default("open"),
    ticketId: uuid("ticket_id"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "tasks_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "tasks_assignee_fk",
      columns: [table.assigneeMembershipId, table.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    // The ticket belongs to the task's property (and so to its organisation).
    foreignKey({
      name: "tasks_ticket_fk",
      columns: [table.ticketId, table.propertyId],
      foreignColumns: [tickets.id, tickets.propertyId],
    }),
    unique("tasks_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("tasks_assignee_idx").on(
      table.orgId,
      table.assigneeMembershipId,
      table.status,
      table.dueOn,
    ),
    index("tasks_property_idx").on(table.orgId, table.propertyId, table.status, table.dueOn),
    check("tasks_status_valid", oneOf(table.status, TASK_STATUS_VALUES)),
    check("tasks_title_length", sql`length(btrim(${table.title})) between 1 and 120`),
    check(
      "tasks_details_length",
      sql`${table.details} is null or length(${table.details}) <= 1000`,
    ),
  ],
);
/* ===== end feature 8 (maintenance) ===== */

// communications
/* ===== feature 11: communications part 1 (appended; see docs/plans/PARALLEL.md) ===== */

/*
 * Announcements, in-app notifications, the email delivery log and notification preferences
 * (doc 04 §4.2.8, spec communications). Tenant tables: RLS enabled + forced with
 * `tenant_isolation` in the custom migration `communications_rls`, which also makes
 * `announcements` and `announcement_properties` immutable, `notifications` update-only on
 * `read_at`, and every table undeletable for `app_rw`. The value lists repeat
 * `src/lib/notifications.ts` (`src/lib/notifications.test.ts` pins them together).
 */
export const NOTIFICATION_KIND_VALUES = [
  "announcement",
  "announcement_urgent",
  "ticket_update",
  // part 2 (scheduled dues reminders)
  "dues_reminder",
] as const;

/**
 * A published announcement (F13.1): written once, never edited or deleted. Counts are written
 * at publish; the delivery log's email counts are computed from `email_deliveries`.
 * `idempotency_key` makes a retried publish return the first announcement (ADR-008).
 */
export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    title: text("title").notNull(),
    body: text("body").notNull(),
    urgent: boolean("urgent").notNull().default(false),
    audienceRoles: text("audience_roles").array().notNull(),
    publishedByUserId: text("published_by_user_id")
      .notNull()
      .references(() => user.id),
    publishedByRole: text("published_by_role", { enum: ORG_ROLE_VALUES }).notNull(),
    staffCount: integer("staff_count").notNull(),
    residentCount: integer("resident_count").notNull(),
    recipientCount: integer("recipient_count").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("announcements_id_org_key").on(table.id, table.orgId),
    unique("announcements_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("announcements_org_created_idx").on(table.orgId, table.createdAt.desc()),
    check("announcements_title_length", sql`length(btrim(${table.title})) between 1 and 120`),
    check("announcements_body_length", sql`length(btrim(${table.body})) between 1 and 5000`),
    check(
      "announcements_roles_valid",
      sql`cardinality(${table.audienceRoles}) > 0 and ${table.audienceRoles} <@ array[${sql.raw(
        ORG_ROLE_VALUES.map((role) => `'${role}'`).join(", "),
      )}]::text[]`,
    ),
    check(
      "announcements_counts_valid",
      sql`${table.staffCount} >= 0 and ${table.residentCount} >= 0 and ${table.recipientCount} = ${table.staffCount} + ${table.residentCount}`,
    ),
  ],
);

/** The properties an announcement was addressed to; composite keys keep it inside one organisation. */
export const announcementProperties = pgTable(
  "announcement_properties",
  {
    orgId: uuid("org_id").notNull(),
    announcementId: uuid("announcement_id").notNull(),
    propertyId: uuid("property_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.announcementId, table.propertyId] }),
    foreignKey({
      name: "announcement_properties_announcement_fk",
      columns: [table.announcementId, table.orgId],
      foreignColumns: [announcements.id, announcements.orgId],
    }),
    foreignKey({
      name: "announcement_properties_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
  ],
);

/**
 * One user's in-app copy of something the organisation told them (their inbox, F13.2). An
 * announcement's body lives on the announcement, not here (`body` is null). Only `read_at` is
 * ever updated; a retried writer is absorbed by `UNIQUE(org_id, user_id, dedup_key)`.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: NOTIFICATION_KIND_VALUES }).notNull(),
    title: text("title").notNull(),
    body: text("body"),
    // An in-app path only.
    link: text("link"),
    announcementId: uuid("announcement_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    dedupKey: text("dedup_key").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "notifications_announcement_fk",
      columns: [table.announcementId, table.orgId],
      foreignColumns: [announcements.id, announcements.orgId],
    }),
    unique("notifications_org_user_dedup_key").on(table.orgId, table.userId, table.dedupKey),
    index("notifications_inbox_idx").on(
      table.orgId,
      table.userId,
      table.readAt,
      table.createdAt.desc(),
    ),
    index("notifications_announcement_idx")
      .on(table.orgId, table.announcementId)
      .where(sql`${table.announcementId} is not null`),
    check("notifications_kind_valid", oneOf(table.kind, NOTIFICATION_KIND_VALUES)),
    check("notifications_link_in_app", sql`${table.link} is null or ${table.link} like '/%'`),
    check("notifications_title_length", sql`length(btrim(${table.title})) between 1 and 120`),
  ],
);
export const DELIVERY_SOURCE_VALUES = ["announcement", "invoice"] as const;
export const DELIVERY_KIND_VALUES = [
  "announcement",
  "announcement_urgent",
  "dues_reminder",
] as const;
export const DELIVERY_STATUS_VALUES = [
  "queued",
  "sending",
  "sent",
  "failed",
  "skipped",
  // reserved: SES bounce events (TD92)
  "bounced",
] as const;

/**
 * One email to one user (the delivery log, F13.2): queued at publish in the same transaction as
 * the business write, then claimed in batches with a lease (`FOR UPDATE SKIP LOCKED`). Only a
 * masked address is kept; the full one is read from the user when the mail is sent. Never
 * deleted. `source_type = 'invoice'` and kind `dues_reminder` are for part 2.
 */
export const emailDeliveries = pgTable(
  "email_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    sourceType: text("source_type", { enum: DELIVERY_SOURCE_VALUES }).notNull(),
    sourceId: uuid("source_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    toMasked: text("to_masked").notNull(),
    kind: text("kind", { enum: DELIVERY_KIND_VALUES }).notNull(),
    status: text("status", { enum: DELIVERY_STATUS_VALUES }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    errorCode: text("error_code"),
    dedupKey: text("dedup_key").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("email_deliveries_org_dedup_key").on(table.orgId, table.dedupKey),
    index("email_deliveries_source_idx").on(
      table.orgId,
      table.sourceType,
      table.sourceId,
      table.status,
    ),
    // For part 2's runner: what is waiting to be sent, or whose lease may have expired.
    index("email_deliveries_pending_idx")
      .on(table.status, table.lockedUntil)
      .where(sql`${table.status} in ('queued', 'sending')`),
    check("email_deliveries_source_valid", oneOf(table.sourceType, DELIVERY_SOURCE_VALUES)),
    check("email_deliveries_kind_valid", oneOf(table.kind, DELIVERY_KIND_VALUES)),
    check("email_deliveries_status_valid", oneOf(table.status, DELIVERY_STATUS_VALUES)),
    check("email_deliveries_attempts_valid", sql`${table.attempts} >= 0`),
  ],
);
export const NOTIFICATION_CHANNEL_VALUES = ["in_app", "email"] as const;

/**
 * A user's choice for one kind and channel in one organisation (F13.3, the consent record: every
 * change is audited). A missing row means the default (on). Essential pairs are never stored.
 * Upserted, never deleted.
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: NOTIFICATION_KIND_VALUES }).notNull(),
    channel: text("channel", { enum: NOTIFICATION_CHANNEL_VALUES }).notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "notification_preferences_user_org_kind_channel_key",
      columns: [table.userId, table.orgId, table.kind, table.channel],
    }),
    check("notification_preferences_kind_valid", oneOf(table.kind, NOTIFICATION_KIND_VALUES)),
    check(
      "notification_preferences_channel_valid",
      oneOf(table.channel, NOTIFICATION_CHANNEL_VALUES),
    ),
  ],
);
/* ===== end feature 11 (communications) ===== */
