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
  // subscriptions part 2: the file was deleted from storage when the organisation was purged
  "purged",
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
    // Office contacts the resident portal shows (resident-portal, [added] A142); all optional.
    officePhone: text("office_phone"),
    emergencyPhone: text("emergency_phone"),
    officeEmail: text("office_email"),
    officeHours: text("office_hours"),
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
      "properties_office_phone_e164",
      sql`${table.officePhone} is null or ${table.officePhone} ~ '^[+][1-9][0-9]{7,14}$'`,
    ),
    check(
      "properties_emergency_phone_e164",
      sql`${table.emergencyPhone} is null or ${table.emergencyPhone} ~ '^[+][1-9][0-9]{7,14}$'`,
    ),
    check(
      "properties_office_hours_length",
      sql`${table.officeHours} is null or length(${table.officeHours}) <= 120`,
    ),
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
    // dashboard-and-reports: target of expenses' composite foreign key to its receipt.
    unique("documents_id_org_key").on(table.id, table.orgId),
    // feature 8 (maintenance): ticket photos are documents owned by a ticket; payments: proofs
    // and receipts; dashboard-and-reports: an expense's receipt is owned by the expense.
    check(
      "documents_owner_type_valid",
      sql`${table.ownerType} in ('resident', 'ticket', 'payment', 'expense', 'settlement')`,
    ),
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
// subscriptions part 2: what a closed subscription goes back to on reopening
export const STATUS_BEFORE_CLOSURE_VALUES = ["trialing", "active", "read_only"] as const;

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
    // subscriptions part 2: account closure (F17.2). All four are set together by
    // `requestClosure` and cleared together by `reopenOrganisation`; `purge_after` is
    // `closed_at` plus `CLOSURE_RETENTION_DAYS`.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by").references(() => user.id),
    purgeAfter: timestamp("purge_after", { withTimezone: true }),
    statusBeforeClosure: text("status_before_closure", { enum: STATUS_BEFORE_CLOSURE_VALUES }),
    // Set once by the purge (platform console), after the retention window: files deleted,
    // personal data anonymised (ADR-024).
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (table) => [
    unique("subscriptions_org_key").on(table.orgId),
    check("subscriptions_status_valid", oneOf(table.status, SUBSCRIPTION_STATUS_VALUES)),
    check(
      "subscriptions_trial_has_end",
      sql`${table.status} <> 'trialing' or ${table.trialEndsAt} is not null`,
    ),
    // subscriptions part 2: `closed` if and only if the closure is recorded.
    check(
      "subscriptions_closure_matches_status",
      sql`(${table.status} = 'closed') = (${table.closedAt} is not null and ${table.purgeAfter} is not null and ${table.statusBeforeClosure} is not null)`,
    ),
    check(
      "subscriptions_closure_all_or_none",
      sql`(${table.closedAt} is null) = (${table.purgeAfter} is null) and (${table.closedAt} is null) = (${table.statusBeforeClosure} is null)`,
    ),
    check(
      "subscriptions_purged_only_when_closed",
      sql`${table.purgedAt} is null or ${table.status} = 'closed'`,
    ),
    check(
      "subscriptions_status_before_closure_valid",
      sql`${table.statusBeforeClosure} is null or ${oneOf(table.statusBeforeClosure, STATUS_BEFORE_CLOSURE_VALUES)}`,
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
    // checkout-and-settlement: the confirmed physical exit (spec F10.3).
    exitedAt: timestamp("exited_at", { withTimezone: true }),
    exitedBy: text("exited_by").references(() => user.id),
    keysReturned: boolean("keys_returned"),
    exitIdempotencyKey: text("exit_idempotency_key"),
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
    uniqueIndex("stays_org_exit_idempotency_key")
      .on(table.orgId, table.exitIdempotencyKey)
      .where(sql`${table.exitIdempotencyKey} is not null`),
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

/* ===== feature 5 (billing): jobs (appended; see docs/plans/PARALLEL.md) ===== */
// billing

export const JOB_STATUS_VALUES = ["queued", "running", "succeeded", "failed", "dead"] as const;

/**
 * The outbox and background work (ADR-010, ADR-023): a tenant row written in the caller's
 * transaction by `enqueue()` and run by the job runner. The payload holds ids only. The type is
 * a format check, not a list, so a feature adds a job type without a migration. RLS (forced)
 * lives in the custom migration `billing_jobs_rls`.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    type: text("type").notNull(),
    payload: jsonb("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    dedupKey: text("dedup_key"),
    status: text("status", { enum: JOB_STATUS_VALUES }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull(),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("jobs_org_dedup_key")
      .on(table.orgId, table.dedupKey)
      .where(sql`${table.dedupKey} is not null`),
    index("jobs_org_status_run_after_idx").on(table.orgId, table.status, table.runAfter),
    check("jobs_status_valid", oneOf(table.status, JOB_STATUS_VALUES)),
    check("jobs_type_format", sql`${table.type} ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$'`),
    check("jobs_attempts_valid", sql`${table.attempts} >= 0 and ${table.maxAttempts} >= 1`),
  ],
);
/* ===== end feature 5 (billing): jobs ===== */

/* ===== feature 5 (billing): core tables (appended; see docs/plans/PARALLEL.md) ===== */
// billing

export const INVOICE_KIND_VALUES = [
  "cycle",
  "adhoc",
  "deposit",
  "adjustment",
  // bulk-import: dues carried over from the old system
  "opening_balance",
] as const;
export const INVOICE_STATUS_VALUES = ["issued", "partially_paid", "paid", "void"] as const;
export const ADJUSTMENT_REASON_VALUES = ["manual", "stay_credit", "late_fee"] as const;
export const INVOICE_LINE_KIND_VALUES = [
  "rent",
  "proration",
  "deposit",
  "fee",
  "extra",
  "discount",
  "concession",
  "late_fee",
  "adjustment",
  // bulk-import
  "opening_balance",
] as const;
export const CYCLE_RUN_STATUS_VALUES = ["queued", "running", "completed", "failed"] as const;
export const LEDGER_ACCOUNT_VALUES = [
  "receivable",
  "deposit_liability",
  "revenue_rent",
  "revenue_fees",
  "revenue_deductions",
  "cash_clearing",
  "provider_fees",
] as const;
export const LEDGER_TRANSACTION_TYPE_VALUES = [
  "charge",
  "payment",
  "allocation_credit",
  "adjustment",
  "deposit",
  "settlement",
  "refund",
  "opening_balance",
  "reversal",
  // payments-and-ledger: a provider's fee posted when a settlement is matched
  "provider_fee",
] as const;

/**
 * Billing settings per property (spec F7.1, A87): the month quarterly, semester and annual
 * periods count from. Kept here so feature 2's `properties` stays as it is.
 */
export const billingSettings = pgTable(
  "billing_settings",
  {
    propertyId: uuid("property_id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    cycleStartMonth: integer("cycle_start_month").notNull().default(1),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "billing_settings_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    check("billing_settings_month_valid", sql`${table.cycleStartMonth} between 1 and 12`),
  ],
);

/**
 * One cycle run per property and period start (spec "Cycle run"): its progress, cursor and the
 * job that works it. A re-run is a new `pass` of the same row.
 */
export const cycleRuns = pgTable(
  "cycle_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    status: text("status", { enum: CYCLE_RUN_STATUS_VALUES }).notNull().default("queued"),
    pass: integer("pass").notNull().default(1),
    cursorResidentId: uuid("cursor_resident_id"),
    residentsExamined: integer("residents_examined").notNull().default(0),
    invoicesIssued: integer("invoices_issued").notNull().default(0),
    creditsIssued: integer("credits_issued").notNull().default(0),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull().default(0),
    lastError: text("last_error"),
    startedBy: text("started_by")
      .notNull()
      .references(() => user.id),
    startedRole: text("started_role", { enum: ORG_ROLE_VALUES }).notNull(),
    jobId: uuid("job_id").references(() => jobs.id),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "cycle_runs_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("cycle_runs_property_period_key").on(table.propertyId, table.periodStart),
    unique("cycle_runs_id_org_key").on(table.id, table.orgId),
    index("cycle_runs_org_property_idx").on(table.orgId, table.propertyId, table.periodStart),
    check("cycle_runs_status_valid", oneOf(table.status, CYCLE_RUN_STATUS_VALUES)),
    check(
      "cycle_runs_counts_valid",
      sql`${table.pass} >= 1 and ${table.residentsExamined} >= 0 and ${table.invoicesIssued} >= 0 and ${table.creditsIssued} >= 0`,
    ),
  ],
);

/** One row per organisation: the next invoice number (gap-free across every kind). */
export const invoiceSequences = pgTable(
  "invoice_sequences",
  {
    orgId: uuid("org_id")
      .primaryKey()
      .references(() => organizations.id),
    nextNumber: bigint("next_number", { mode: "number" }).notNull().default(1),
  },
  (table) => [check("invoice_sequences_next_valid", sql`${table.nextNumber} >= 1`)],
);

/**
 * An invoice (doc 04 §4.2.5, spec "Cycle run"): issued at once, never changed afterwards (a
 * database trigger allows only the void fields, the paid statuses of feature 6 and the set-once
 * PDF fields). Corrections are new invoices of kind `adjustment`. The stay's composite foreign
 * key, the lines-sum and immutability triggers and RLS are in the custom migration
 * `billing_core_constraints`.
 */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    stayId: uuid("stay_id"),
    number: text("number").notNull(),
    kind: text("kind", { enum: INVOICE_KIND_VALUES }).notNull(),
    periodStart: date("period_start", { mode: "string" }),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: text("status", { enum: INVOICE_STATUS_VALUES }).notNull().default("issued"),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull(),
    // Everything the PDF shows (P34): organisation, property, resident (phone masked), bed,
    // lines, dates, the late-fee policy and, for an adjustment, the invoice it adjusts.
    snapshot: jsonb("snapshot").notNull(),
    lateFeePaise: bigint("late_fee_paise", { mode: "number" }).notNull().default(0),
    lateFeeFrom: date("late_fee_from", { mode: "string" }),
    adjustsInvoiceId: uuid("adjusts_invoice_id"),
    adjustmentReason: text("adjustment_reason", { enum: ADJUSTMENT_REASON_VALUES }),
    cycleRunId: uuid("cycle_run_id"),
    createdBy: text("created_by").references(() => user.id),
    createdRole: text("created_role", { enum: ORG_ROLE_VALUES }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
    pdfStoredAt: timestamp("pdf_stored_at", { withTimezone: true }),
    voidPdfStoredAt: timestamp("void_pdf_stored_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "invoices_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "invoices_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    foreignKey({
      name: "invoices_adjusts_fk",
      columns: [table.adjustsInvoiceId, table.orgId],
      foreignColumns: [table.id, table.orgId],
    }),
    foreignKey({
      name: "invoices_cycle_run_fk",
      columns: [table.cycleRunId, table.orgId],
      foreignColumns: [cycleRuns.id, cycleRuns.orgId],
    }),
    unique("invoices_id_org_key").on(table.id, table.orgId),
    unique("invoices_org_number_key").on(table.orgId, table.number),
    unique("invoices_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    // Invariant 3 (F7.3, ADR-008): one cycle invoice per property, resident and period; a void
    // one frees the key (A81).
    uniqueIndex("invoices_cycle_key")
      .on(table.orgId, table.propertyId, table.residentId, table.periodStart)
      .where(sql`${table.kind} = 'cycle' and ${table.status} <> 'void'`),
    // At most one live deposit invoice per stay (A83).
    uniqueIndex("invoices_deposit_stay_key")
      .on(table.stayId)
      .where(sql`${table.kind} = 'deposit' and ${table.status} <> 'void'`),
    // bulk-import: at most one live opening balance per resident; a void one frees the key, and
    // a correction is a void and a new import.
    uniqueIndex("invoices_opening_balance_key")
      .on(table.orgId, table.residentId)
      .where(sql`${table.kind} = 'opening_balance' and ${table.status} <> 'void'`),
    index("invoices_property_issue_idx").on(
      table.orgId,
      table.propertyId,
      table.issueDate.desc(),
      table.id.desc(),
    ),
    index("invoices_resident_issue_idx").on(
      table.orgId,
      table.residentId,
      table.issueDate.desc(),
      table.id.desc(),
    ),
    index("invoices_adjusts_idx").on(table.adjustsInvoiceId),
    check("invoices_kind_valid", oneOf(table.kind, INVOICE_KIND_VALUES)),
    check("invoices_status_valid", oneOf(table.status, INVOICE_STATUS_VALUES)),
    check(
      "invoices_adjustment_reason_valid",
      sql`${table.adjustmentReason} is null or ${oneOf(table.adjustmentReason, ADJUSTMENT_REASON_VALUES)}`,
    ),
    check("invoices_total_valid", sql`${table.kind} = 'adjustment' or ${table.totalPaise} >= 0`),
    check(
      "invoices_adjustment_link",
      sql`(${table.kind} = 'adjustment') = (${table.adjustsInvoiceId} is not null) and (${table.kind} = 'adjustment') = (${table.adjustmentReason} is not null)`,
    ),
    check(
      "invoices_cycle_has_period",
      sql`${table.kind} <> 'cycle' or ${table.periodStart} is not null`,
    ),
    check("invoices_late_fee_valid", sql`${table.lateFeePaise} >= 0`),
    check(
      "invoices_void_fields",
      sql`(${table.status} = 'void') = (${table.voidedAt} is not null)`,
    ),
  ],
);

/** The lines of an invoice: append-only, summing to the invoice's total (a deferred trigger). */
export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    kind: text("kind", { enum: INVOICE_LINE_KIND_VALUES }).notNull(),
    description: text("description").notNull(),
    // Signed: a discount, a concession or a credit is negative.
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    stayId: uuid("stay_id"),
    stayChargeId: uuid("stay_charge_id"),
    periodFrom: date("period_from", { mode: "string" }),
    periodTo: date("period_to", { mode: "string" }),
    // A discount that was cut to fit the invoice's charges (A84).
    capped: boolean("capped").notNull().default(false),
    position: integer("position").notNull(),
  },
  (table) => [
    foreignKey({
      name: "invoice_lines_invoice_fk",
      columns: [table.invoiceId, table.orgId],
      foreignColumns: [invoices.id, invoices.orgId],
    }),
    unique("invoice_lines_invoice_position_key").on(table.invoiceId, table.position),
    index("invoice_lines_stay_idx").on(table.stayId),
    check("invoice_lines_kind_valid", oneOf(table.kind, INVOICE_LINE_KIND_VALUES)),
    check(
      "invoice_lines_period_valid",
      sql`(${table.periodFrom} is null) = (${table.periodTo} is null) and (${table.periodFrom} is null or ${table.periodTo} > ${table.periodFrom})`,
    ),
    check(
      "invoice_lines_description_length",
      sql`length(btrim(${table.description})) between 1 and 300`,
    ),
  ],
);

/**
 * The ledger core (ADR-006, doc 04 §4.2.6): append-only, every transaction summing to zero
 * (deferred trigger). Debit is positive, credit negative. Billing posts invoices, adjustments
 * and voids here; payments (feature 6) add their own postings without a schema change.
 */
export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    residentId: uuid("resident_id"),
    type: text("type", { enum: LEDGER_TRANSACTION_TYPE_VALUES }).notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    // A reversal names the transaction it undoes, at most once.
    reversesTransactionId: uuid("reverses_transaction_id").unique(),
    memo: text("memo"),
    createdBy: text("created_by").references(() => user.id),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "ledger_transactions_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    foreignKey({
      name: "ledger_transactions_reverses_fk",
      columns: [table.reversesTransactionId, table.orgId],
      foreignColumns: [table.id, table.orgId],
    }),
    unique("ledger_transactions_id_org_key").on(table.id, table.orgId),
    index("ledger_transactions_source_idx").on(table.orgId, table.sourceType, table.sourceId),
    index("ledger_transactions_resident_idx").on(table.orgId, table.residentId),
    check("ledger_transactions_type_valid", oneOf(table.type, LEDGER_TRANSACTION_TYPE_VALUES)),
  ],
);

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    transactionId: uuid("transaction_id").notNull(),
    residentId: uuid("resident_id"),
    account: text("account", { enum: LEDGER_ACCOUNT_VALUES }).notNull(),
    // Signed: debit +, credit −. Never 0.
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "ledger_entries_transaction_fk",
      columns: [table.transactionId, table.orgId],
      foreignColumns: [ledgerTransactions.id, ledgerTransactions.orgId],
    }),
    foreignKey({
      name: "ledger_entries_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    index("ledger_entries_transaction_idx").on(table.transactionId),
    index("ledger_entries_resident_account_idx").on(table.orgId, table.residentId, table.account),
    check("ledger_entries_account_valid", oneOf(table.account, LEDGER_ACCOUNT_VALUES)),
    check("ledger_entries_amount_nonzero", sql`${table.amountPaise} <> 0`),
  ],
);
/* ===== end feature 5 (billing): core tables ===== */

/* ===== feature 5 (billing): charges (appended; see docs/plans/PARALLEL.md) ===== */
// billing

export const CHARGE_KIND_VALUES = ["fee", "extra", "discount", "concession"] as const;

/**
 * A reusable monthly charge of a property (spec F7.2): a fee or extra (positive) or a discount or
 * concession (stored positive, billed negative). An archived template can't be attached any more;
 * charges already attached keep running. The name is unique among the active ones.
 */
export const chargeTemplates = pgTable(
  "charge_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: CHARGE_KIND_VALUES }).notNull(),
    monthlyPaise: bigint("monthly_paise", { mode: "number" }).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => user.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "charge_templates_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("charge_templates_id_org_key").on(table.id, table.orgId),
    uniqueIndex("charge_templates_active_name_key")
      .on(table.propertyId, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} is null`),
    index("charge_templates_property_idx").on(table.orgId, table.propertyId),
    check("charge_templates_kind_valid", oneOf(table.kind, CHARGE_KIND_VALUES)),
    check("charge_templates_amount_valid", sql`${table.monthlyPaise} > 0`),
    check("charge_templates_name_length", sql`length(btrim(${table.name})) between 1 and 80`),
  ],
);

/**
 * A recurring monthly charge on a stay with effective dates (spec F7.2): billed like rent, over
 * the same ranges, clipped to its dates; it follows the stay through a transfer. Never deleted:
 * ending sets `effective_to`. `idempotency_key` makes a retried add return the first charge.
 */
export const stayCharges = pgTable(
  "stay_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    stayId: uuid("stay_id").notNull(),
    templateId: uuid("template_id"),
    kind: text("kind", { enum: CHARGE_KIND_VALUES }).notNull(),
    description: text("description").notNull(),
    monthlyPaise: bigint("monthly_paise", { mode: "number" }).notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    // Exclusive: the first day it no longer applies.
    effectiveTo: date("effective_to", { mode: "string" }),
    endedBy: text("ended_by").references(() => user.id),
    idempotencyKey: text("idempotency_key").notNull(),
    createdBy: text("created_by").references(() => user.id),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "stay_charges_stay_fk",
      columns: [table.stayId, table.orgId],
      foreignColumns: [stays.id, stays.orgId],
    }),
    foreignKey({
      name: "stay_charges_template_fk",
      columns: [table.templateId, table.orgId],
      foreignColumns: [chargeTemplates.id, chargeTemplates.orgId],
    }),
    unique("stay_charges_id_org_key").on(table.id, table.orgId),
    unique("stay_charges_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("stay_charges_stay_idx").on(table.orgId, table.stayId),
    check("stay_charges_kind_valid", oneOf(table.kind, CHARGE_KIND_VALUES)),
    check("stay_charges_amount_valid", sql`${table.monthlyPaise} > 0`),
    check(
      "stay_charges_dates_valid",
      sql`${table.effectiveTo} is null or ${table.effectiveTo} > ${table.effectiveFrom}`,
    ),
    check(
      "stay_charges_description_length",
      sql`length(btrim(${table.description})) between 1 and 120`,
    ),
  ],
);
/* ===== end feature 5 (billing): charges ===== */

/* ===== feature 5 (billing): corrections (appended; see docs/plans/PARALLEL.md) ===== */
// billing

export const CORRECTION_KIND_VALUES = ["adjustment", "void"] as const;
export const CORRECTION_STATUS_VALUES = ["pending_approval", "applied", "rejected"] as const;
export const CORRECTION_LINE_KIND_VALUES = ["rent", "fee", "extra"] as const;

/**
 * A request to adjust or void an invoice (spec F7.4, A85): applied at once below the approval
 * threshold, pending a second approver at or above it. Every adjustment or void leaves one row, so
 * a retry by `idempotency_key` finds its result and a void has an id its PDF is keyed by. Never
 * deleted: a decision changes the status.
 */
export const invoiceCorrections = pgTable(
  "invoice_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    kind: text("kind", { enum: CORRECTION_KIND_VALUES }).notNull(),
    lineKind: text("line_kind", { enum: CORRECTION_LINE_KIND_VALUES }),
    // An adjustment's signed amount; a void's is the invoice's total (what the threshold judges).
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    status: text("status", { enum: CORRECTION_STATUS_VALUES }).notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    requestedRole: text("requested_role", { enum: ORG_ROLE_VALUES }).notNull(),
    decidedBy: text("decided_by").references(() => user.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    resultInvoiceId: uuid("result_invoice_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "invoice_corrections_invoice_fk",
      columns: [table.invoiceId, table.orgId],
      foreignColumns: [invoices.id, invoices.orgId],
    }),
    foreignKey({
      name: "invoice_corrections_result_fk",
      columns: [table.resultInvoiceId, table.orgId],
      foreignColumns: [invoices.id, invoices.orgId],
    }),
    unique("invoice_corrections_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("invoice_corrections_pending_idx").on(table.orgId, table.status, table.createdAt),
    index("invoice_corrections_invoice_idx").on(table.invoiceId),
    check("invoice_corrections_kind_valid", oneOf(table.kind, CORRECTION_KIND_VALUES)),
    check("invoice_corrections_status_valid", oneOf(table.status, CORRECTION_STATUS_VALUES)),
    check(
      "invoice_corrections_line_kind_valid",
      sql`${table.lineKind} is null or ${oneOf(table.lineKind, CORRECTION_LINE_KIND_VALUES)}`,
    ),
    check(
      "invoice_corrections_shape",
      sql`(${table.kind} = 'adjustment') = (${table.lineKind} is not null)`,
    ),
    // A pending request has no decision; a rejection has who decided.
    check(
      "invoice_corrections_decided",
      sql`(${table.status} <> 'pending_approval' or (${table.decidedBy} is null and ${table.decidedAt} is null)) and (${table.status} <> 'rejected' or ${table.decidedBy} is not null)`,
    ),
    check(
      "invoice_corrections_reason_length",
      sql`length(btrim(${table.reason})) between 1 and 500`,
    ),
  ],
);
/* ===== end feature 5 (billing): corrections ===== */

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
  // payments
  "payment",
  // checkout-and-settlement
  "checkout_update",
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
    // communications part 2: the dispatcher's automatic retries and the failure lists.
    index("email_deliveries_failed_idx")
      .on(table.orgId, table.lastAttemptAt)
      .where(sql`${table.status} = 'failed'`),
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

/* ===== communications part 2 (appended; see docs/plans/PARALLEL.md) ===== */
// communications part 2

export const SCHEDULED_ANNOUNCEMENT_STATUS_VALUES = [
  "scheduled",
  "published",
  "cancelled",
  "failed",
] as const;

/**
 * An announcement waiting for its time (F13.1 with `publishAt`). The job at `publish_at` re-checks
 * and publishes through part 1's core into `announcements` (which stays immutable). `app_rw` may
 * update only the status columns, never the text, audience or time, and never delete (custom
 * migration `communications_scheduled_rls`, which also enables forced RLS).
 */
export const scheduledAnnouncements = pgTable(
  "scheduled_announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyIds: uuid("property_ids").array().notNull(),
    audienceRoles: text("audience_roles").array().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    urgent: boolean("urgent").notNull().default(false),
    publishAt: timestamp("publish_at", { withTimezone: true }).notNull(),
    status: text("status", { enum: SCHEDULED_ANNOUNCEMENT_STATUS_VALUES })
      .notNull()
      .default("scheduled"),
    failureCode: text("failure_code"),
    announcementId: uuid("announcement_id"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdByRole: text("created_by_role", { enum: ORG_ROLE_VALUES }).notNull(),
    cancelledByUserId: text("cancelled_by_user_id").references(() => user.id),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "scheduled_announcements_announcement_fk",
      columns: [table.announcementId, table.orgId],
      foreignColumns: [announcements.id, announcements.orgId],
    }),
    unique("scheduled_announcements_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("scheduled_announcements_status_idx").on(table.orgId, table.status, table.publishAt),
    check(
      "scheduled_announcements_status_valid",
      oneOf(table.status, SCHEDULED_ANNOUNCEMENT_STATUS_VALUES),
    ),
    check("scheduled_announcements_properties_valid", sql`cardinality(${table.propertyIds}) > 0`),
    check(
      "scheduled_announcements_roles_valid",
      sql`cardinality(${table.audienceRoles}) > 0 and ${table.audienceRoles} <@ array[${sql.raw(
        ORG_ROLE_VALUES.map((role) => `'${role}'`).join(", "),
      )}]::text[]`,
    ),
    check(
      "scheduled_announcements_title_length",
      sql`length(btrim(${table.title})) between 1 and 120`,
    ),
    check(
      "scheduled_announcements_body_length",
      sql`length(btrim(${table.body})) between 1 and 5000`,
    ),
  ],
);
/* ===== end communications part 2 ===== */

/* ===== subscriptions part 2: organisation export (appended; see docs/plans/PARALLEL.md) ===== */
// subscriptions part 2

export const ORG_EXPORT_STATUS_VALUES = ["running", "ready", "failed", "purged"] as const;

/**
 * The bookkeeping of an organisation export (F17.2): who asked, how it went, and where the zip
 * is. `storage_key` is internal (`org/<orgId>/<uuid>`) and never exported. At most one `running`
 * row per organisation (the partial unique index): a second request returns the first.
 * `purged` marks an export whose object purge deleted. RLS (`tenant_isolation`) and the grants
 * live in the custom migration `subs2_org_exports_rls`.
 */
export const orgExports = pgTable(
  "org_exports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: ORG_EXPORT_STATUS_VALUES }).notNull().default("running"),
    // A reason code (`timeout`, `storage`, `internal`, `stale`), never a message with data.
    failureReason: text("failure_reason"),
    storageKey: text("storage_key"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    sha256: text("sha256"),
    rowCounts: jsonb("row_counts"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("org_exports_one_running")
      .on(table.orgId)
      .where(sql`${table.status} = 'running'`),
    index("org_exports_org_started_idx").on(table.orgId, table.startedAt.desc(), table.id),
    check("org_exports_status_valid", oneOf(table.status, ORG_EXPORT_STATUS_VALUES)),
    check(
      "org_exports_ready_has_object",
      sql`${table.status} <> 'ready' or (${table.storageKey} is not null and ${table.sizeBytes} is not null and ${table.sha256} is not null and ${table.readyAt} is not null)`,
    ),
  ],
);
/* ===== end subscriptions part 2 ===== */

/* ===== payments-and-ledger (appended; see docs/plans/PARALLEL.md) ===== */
// payments

export const PAYMENT_METHOD_VALUES = [
  "cash",
  "bank_transfer",
  "upi_offline",
  "online",
  "opening_balance",
] as const;
export const PAYMENT_STATUS_VALUES = ["pending", "succeeded", "failed", "reversed"] as const;
export const PAYMENT_PROOF_STATUS_VALUES = ["pending", "accepted", "rejected"] as const;

/**
 * Money received from a resident (F8). An offline payment is `succeeded` at once; an online one
 * starts `pending` and succeeds only from a verified provider event or a matched settlement; a
 * claim is `pending` with `proof_status = pending` until staff review the proof. Everything the
 * receipt shows is in `snapshot`. The database keeps the rules (custom migration
 * `payments_core_constraints`): only the status, `failure_code` and set-once fields change, the
 * status follows the state machine, rows are never deleted.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    method: text("method", { enum: PAYMENT_METHOD_VALUES }).notNull(),
    provider: text("provider"),
    providerOrderId: text("provider_order_id"),
    providerPaymentId: text("provider_payment_id"),
    checkoutUrl: text("checkout_url"),
    status: text("status", { enum: PAYMENT_STATUS_VALUES }).notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    receivedOn: date("received_on", { mode: "string" }),
    requestedInvoiceIds: uuid("requested_invoice_ids").array(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    failureCode: text("failure_code"),
    reference: text("reference"),
    note: text("note"),
    proofDocumentId: uuid("proof_document_id").references(() => documents.id),
    proofStatus: text("proof_status", { enum: PAYMENT_PROOF_STATUS_VALUES }),
    reviewNote: text("review_note"),
    reviewedBy: text("reviewed_by").references(() => user.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    receiptNumber: text("receipt_number"),
    snapshot: jsonb("snapshot"),
    ledgerTransactionId: uuid("ledger_transaction_id"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedBy: text("reversed_by").references(() => user.id),
    reverseReason: text("reverse_reason"),
    pdfStoredAt: timestamp("pdf_stored_at", { withTimezone: true }),
    reversedPdfStoredAt: timestamp("reversed_pdf_stored_at", { withTimezone: true }),
    recordedBy: text("recorded_by").references(() => user.id),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "payments_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "payments_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    foreignKey({
      name: "payments_ledger_transaction_fk",
      columns: [table.ledgerTransactionId, table.orgId],
      foreignColumns: [ledgerTransactions.id, ledgerTransactions.orgId],
    }),
    unique("payments_id_org_key").on(table.id, table.orgId),
    unique("payments_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    unique("payments_org_receipt_number_key").on(table.orgId, table.receiptNumber),
    uniqueIndex("payments_provider_payment_key")
      .on(table.provider, table.providerPaymentId)
      .where(sql`${table.providerPaymentId} is not null`),
    // One live online payment per resident (A113).
    uniqueIndex("payments_one_pending_online")
      .on(table.orgId, table.residentId)
      .where(sql`${table.method} = 'online' and ${table.status} = 'pending'`),
    index("payments_resident_received_idx").on(
      table.orgId,
      table.residentId,
      table.receivedOn.desc(),
      table.id,
    ),
    index("payments_property_received_idx").on(
      table.orgId,
      table.propertyId,
      table.receivedOn.desc(),
      table.id,
    ),
    index("payments_online_status_idx")
      .on(table.orgId, table.status, table.createdAt)
      .where(sql`${table.method} = 'online'`),
    check("payments_method_valid", oneOf(table.method, PAYMENT_METHOD_VALUES)),
    check("payments_status_valid", oneOf(table.status, PAYMENT_STATUS_VALUES)),
    check("payments_proof_status_valid", oneOf(table.proofStatus, PAYMENT_PROOF_STATUS_VALUES)),
    check(
      "payments_amount_valid",
      sql`${table.amountPaise} > 0 and ${table.amountPaise} <= 1000000000000`,
    ),
    check(
      "payments_reference_required",
      sql`${table.method} not in ('bank_transfer', 'upi_offline') or ${table.reference} is not null`,
    ),
    check(
      "payments_receipt_iff_succeeded",
      sql`(${table.receiptNumber} is not null) = (${table.status} in ('succeeded', 'reversed'))`,
    ),
  ],
);

/**
 * The part of a payment applied to one invoice (F9.2). Never deleted: a release marks the row
 * (who, when, why) and a partial release adds a new row for the part that stays.
 */
export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    // The source of the money: a payment, or (review-round-1 AC15, ADR-033) the settlement whose
    // dues offset paid the invoice out of the deposit. Exactly one of the two.
    paymentId: uuid("payment_id"),
    settlementId: uuid("settlement_id"),
    invoiceId: uuid("invoice_id").notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    createdAt: createdAt(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: text("released_by").references(() => user.id),
    releaseReason: text("release_reason"),
  },
  (table) => [
    foreignKey({
      name: "payment_allocations_payment_fk",
      columns: [table.paymentId, table.orgId],
      foreignColumns: [payments.id, payments.orgId],
    }),
    foreignKey({
      name: "payment_allocations_invoice_fk",
      columns: [table.invoiceId, table.orgId],
      foreignColumns: [invoices.id, invoices.orgId],
    }),
    index("payment_allocations_invoice_idx").on(table.orgId, table.invoiceId),
    index("payment_allocations_payment_idx").on(table.orgId, table.paymentId),
    foreignKey({
      name: "payment_allocations_settlement_fk",
      columns: [table.settlementId, table.orgId],
      foreignColumns: [settlements.id, settlements.orgId],
    }),
    index("payment_allocations_settlement_idx").on(table.orgId, table.settlementId),
    check(
      "payment_allocations_one_source",
      sql`(${table.paymentId} is null) <> (${table.settlementId} is null)`,
    ),
    check("payment_allocations_amount_positive", sql`${table.amountPaise} > 0`),
    check(
      "payment_allocations_release_complete",
      sql`(${table.releasedAt} is null) = (${table.releaseReason} is null)`,
    ),
  ],
);

/** The organisation's receipt counter (`RCT-000001`), gap-free, locked last in a payment write. */
export const receiptSequences = pgTable(
  "receipt_sequences",
  {
    orgId: uuid("org_id")
      .primaryKey()
      .references(() => organizations.id),
    nextNumber: integer("next_number").notNull().default(1),
  },
  (table) => [check("receipt_sequences_next_positive", sql`${table.nextNumber} >= 1`)],
);

export const PAYMENT_EVENT_OUTCOME_VALUES = ["applied", "no_change", "duplicate", "error"] as const;

/**
 * One verified provider webhook call (ADR-025): the parsed fields and a SHA-256 of the body,
 * never the raw payload (Razorpay payloads carry the payer's email and phone). A tenant table:
 * the organisation comes from the signed notes before the transaction opens. Unique per
 * (organisation, provider, event id), so a duplicate callback is stored once. Never updated or
 * deleted (custom migration `payments_events_rls`).
 */
export const paymentEvents = pgTable(
  "payment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    kind: text("kind").notNull(),
    paymentId: uuid("payment_id").notNull(),
    providerPaymentId: text("provider_payment_id"),
    amountPaise: bigint("amount_paise", { mode: "number" }),
    bodySha256: text("body_sha256").notNull(),
    outcome: text("outcome", { enum: PAYMENT_EVENT_OUTCOME_VALUES }).notNull(),
    errorCode: text("error_code"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "payment_events_payment_fk",
      columns: [table.paymentId, table.orgId],
      foreignColumns: [payments.id, payments.orgId],
    }),
    unique("payment_events_org_provider_event_key").on(table.orgId, table.provider, table.eventId),
    index("payment_events_payment_idx").on(table.orgId, table.paymentId),
    check("payment_events_outcome_valid", oneOf(table.outcome, PAYMENT_EVENT_OUTCOME_VALUES)),
    check(
      "payment_events_error_has_code",
      sql`(${table.outcome} = 'error') = (${table.errorCode} is not null)`,
    ),
  ],
);

/**
 * One row of the provider's payout for one provider payment (F9.2, F9.3): gross, fee, tax and net.
 * Only rows tied to this organisation's payments, or naming it in the notes, are stored. Unique
 * per (organisation, provider, settlement ref, provider payment id), so fetching again adds
 * nothing; a payment is matched by at most one row. The match fields are set once (custom
 * migration `payments_settlements_rls`); a row is never deleted.
 */
export const providerSettlements = pgTable(
  "provider_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    provider: text("provider").notNull(),
    settlementRef: text("settlement_ref").notNull(),
    providerPaymentId: text("provider_payment_id").notNull(),
    grossPaise: bigint("gross_paise", { mode: "number" }).notNull(),
    feePaise: bigint("fee_paise", { mode: "number" }).notNull(),
    taxPaise: bigint("tax_paise", { mode: "number" }).notNull(),
    netPaise: bigint("net_paise", { mode: "number" }).notNull(),
    settledOn: date("settled_on", { mode: "string" }).notNull(),
    notesOrg: boolean("notes_org").notNull().default(false),
    matchedPaymentId: uuid("matched_payment_id"),
    matchedBy: text("matched_by").references(() => user.id),
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    feeTransactionId: uuid("fee_transaction_id"),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "provider_settlements_payment_fk",
      columns: [table.matchedPaymentId, table.orgId],
      foreignColumns: [payments.id, payments.orgId],
    }),
    foreignKey({
      name: "provider_settlements_fee_transaction_fk",
      columns: [table.feeTransactionId, table.orgId],
      foreignColumns: [ledgerTransactions.id, ledgerTransactions.orgId],
    }),
    unique("provider_settlements_id_org_key").on(table.id, table.orgId),
    unique("provider_settlements_natural_key").on(
      table.orgId,
      table.provider,
      table.settlementRef,
      table.providerPaymentId,
    ),
    uniqueIndex("provider_settlements_one_per_payment")
      .on(table.matchedPaymentId)
      .where(sql`${table.matchedPaymentId} is not null`),
    index("provider_settlements_org_settled_idx").on(table.orgId, table.settledOn.desc(), table.id),
    check(
      "provider_settlements_amounts_valid",
      sql`${table.grossPaise} > 0 and ${table.feePaise} >= 0 and ${table.taxPaise} >= 0`,
    ),
  ],
);
/* ===== end payments-and-ledger ===== */

/* ===== dashboard-and-reports (appended; see docs/plans/PARALLEL.md) ===== */
// dashboard-and-reports

export const EXPENSE_CATEGORY_VALUES = [
  "utilities",
  "repairs",
  "salaries",
  "food",
  "supplies",
  "rent_and_lease",
  "internet_and_phone",
  "other",
] as const;
export const EXPENSE_MODE_VALUES = ["cash", "bank_transfer", "upi", "card", "other"] as const;

/**
 * Money the organisation spent for a property (F11.1, A134, A135). Append-only: a database trigger
 * (custom migration `expenses_rls`) refuses DELETE and any UPDATE except setting the void fields
 * once, `receipt_document_id` once and purge's placeholder for `vendor` and `description`. A
 * correction is a void plus a new expense. Not a ledger posting (ADR-006 accounts are per
 * resident). `receipt_document_id` is a `documents` row owned by the expense.
 */
export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    category: text("category", { enum: EXPENSE_CATEGORY_VALUES }).notNull(),
    vendor: text("vendor").notNull(),
    description: text("description"),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    spentOn: date("spent_on", { mode: "string" }).notNull(),
    mode: text("mode", { enum: EXPENSE_MODE_VALUES }).notNull(),
    receiptDocumentId: uuid("receipt_document_id"),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
    idempotencyKey: text("idempotency_key").notNull(),
  },
  (table) => [
    foreignKey({
      name: "expenses_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "expenses_receipt_fk",
      columns: [table.receiptDocumentId, table.orgId],
      foreignColumns: [documents.id, documents.orgId],
    }),
    unique("expenses_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("expenses_org_property_spent_idx").on(
      table.orgId,
      table.propertyId,
      table.spentOn.desc(),
      table.id,
    ),
    check("expenses_category_valid", oneOf(table.category, EXPENSE_CATEGORY_VALUES)),
    check("expenses_mode_valid", oneOf(table.mode, EXPENSE_MODE_VALUES)),
    check("expenses_amount_valid", sql`${table.amountPaise} between 1 and 1000000000000`),
    check("expenses_spent_on_valid", sql`${table.spentOn} >= date '2000-01-01'`),
    check("expenses_vendor_length", sql`length(btrim(${table.vendor})) between 1 and 120`),
    check(
      "expenses_description_length",
      sql`${table.description} is null or length(${table.description}) <= 500`,
    ),
    check(
      "expenses_void_fields",
      sql`(${table.voidedAt} is null) = (${table.voidedBy} is null) and (${table.voidedAt} is null) = (${table.voidReason} is null)`,
    ),
    check(
      "expenses_void_reason_length",
      sql`${table.voidReason} is null or length(btrim(${table.voidReason})) between 1 and 500`,
    ),
  ],
);

export const REPORT_EXPORT_REPORT_VALUES = [
  "occupancy",
  "vacancy",
  "arrivals",
  "overdue",
  "tickets",
  "expenses",
  // dashboard-and-reports part 2
  "departures",
  "finance",
] as const;
export const REPORT_EXPORT_FORMAT_VALUES = ["csv", "xlsx", "pdf"] as const;
export const REPORT_EXPORT_STATUS_VALUES = ["queued", "running", "ready", "failed"] as const;

/**
 * One generated file of one report (F16.1, A136): who asked, the allow-listed filters (values and
 * ids only, plus the property `scope` the file covers), the instant it is pinned to, how the job
 * went and where the file is. `storage_key` is internal and never exported. Only the requester
 * downloads it, for `EXPORT_KEEP_DAYS`. RLS lives in the custom migration `report_exports_rls`.
 */
export const reportExports = pgTable(
  "report_exports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    report: text("report", { enum: REPORT_EXPORT_REPORT_VALUES }).notNull(),
    format: text("format", { enum: REPORT_EXPORT_FORMAT_VALUES }).notNull(),
    filters: jsonb("filters").notNull().default({}),
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    status: text("status", { enum: REPORT_EXPORT_STATUS_VALUES }).notNull().default("queued"),
    // A reason code (`forbidden`, `timeout`, `storage`, `internal`), never a message with data.
    failureReason: text("failure_reason"),
    rowCount: integer("row_count"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    storageKey: text("storage_key"),
    jobId: uuid("job_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
  },
  (table) => [
    unique("report_exports_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    index("report_exports_org_requester_idx").on(
      table.orgId,
      table.requestedBy,
      table.createdAt.desc(),
      table.id,
    ),
    check("report_exports_report_valid", oneOf(table.report, REPORT_EXPORT_REPORT_VALUES)),
    check("report_exports_format_valid", oneOf(table.format, REPORT_EXPORT_FORMAT_VALUES)),
    check("report_exports_status_valid", oneOf(table.status, REPORT_EXPORT_STATUS_VALUES)),
    check(
      "report_exports_ready_has_object",
      sql`${table.status} <> 'ready' or (${table.storageKey} is not null and ${table.sizeBytes} is not null and ${table.rowCount} is not null and ${table.readyAt} is not null)`,
    ),
  ],
);
/* ===== end dashboard-and-reports ===== */

/* ===== checkout-and-settlement (wave 7 track C; appended, see docs/plans/PARALLEL.md) ===== */
// checkout-and-settlement

export const NOTICE_STATUS_VALUES = ["active", "withdrawn", "completed"] as const;

/**
 * A resident's notice to leave (F10.1, spec checkout-and-settlement). The `original` snapshot and
 * the submission facts are written once and never change (a trigger in the custom migration
 * `checkout_notices_constraints` refuses it); only `status` (active to withdrawn or completed),
 * the withdrawal fields and `completed_at` may. One active notice per stay (partial unique
 * index). The foreign key to the stay, RLS (`tenant_isolation`), the no-delete grant and the
 * immutability trigger live in the custom migration.
 */
export const notices = pgTable(
  "notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    stayId: uuid("stay_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    submittedBy: text("submitted_by")
      .notNull()
      .references(() => user.id),
    submittedRole: text("submitted_role", { enum: ORG_ROLE_VALUES }).notNull(),
    intendedExitDate: date("intended_exit_date", { mode: "string" }),
    computedExitDate: date("computed_exit_date", { mode: "string" }).notNull(),
    reason: text("reason"),
    original: jsonb("original").notNull(),
    status: text("status", { enum: NOTICE_STATUS_VALUES }).notNull().default("active"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    withdrawnBy: text("withdrawn_by").references(() => user.id),
    withdrawalReason: text("withdrawal_reason"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "notices_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "notices_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    unique("notices_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    uniqueIndex("notices_one_active_per_stay")
      .on(table.stayId)
      .where(sql`${table.status} = 'active'`),
    index("notices_org_property_status_exit_idx").on(
      table.orgId,
      table.propertyId,
      table.status,
      table.computedExitDate,
    ),
    index("notices_org_resident_idx").on(table.orgId, table.residentId),
    check("notices_status_valid", oneOf(table.status, NOTICE_STATUS_VALUES)),
    check("notices_role_valid", oneOf(table.submittedRole, ORG_ROLE_VALUES)),
    check(
      "notices_withdrawal_complete",
      sql`${table.status} <> 'withdrawn' or (${table.withdrawnAt} is not null and ${table.withdrawnBy} is not null and ${table.withdrawalReason} is not null)`,
    ),
  ],
);
export const SETTLEMENT_STATUS_VALUES = [
  "draft",
  "pending_approval",
  "disputed",
  "returned",
  "approved",
  "closed",
  "refunded",
  "cancelled",
] as const;
export const DEDUCTION_CATEGORY_VALUES = [
  "damage",
  "missing_item",
  "cleaning",
  "notice_shortfall",
  "unpaid_charges_other",
] as const;

/**
 * A resident's settlement (F10.2): the inspection, itemised deductions and, once approved, the
 * stored figures. One live settlement per stay (partial unique index). The figure columns stay
 * null until approval and never change after (trigger in `checkout_settlements_constraints`,
 * which also holds forward-only status changes, the stay foreign key, RLS and the no-delete rule).
 */
export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    stayId: uuid("stay_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    status: text("status", { enum: SETTLEMENT_STATUS_VALUES }).notNull().default("draft"),
    inspectionItems: jsonb("inspection_items"),
    inspectionNotes: text("inspection_notes"),
    inspectedBy: text("inspected_by").references(() => user.id),
    inspectedAt: timestamp("inspected_at", { withTimezone: true }),
    submittedBy: text("submitted_by").references(() => user.id),
    submittedRole: text("submitted_role", { enum: ORG_ROLE_VALUES }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    submissionCount: integer("submission_count").notNull().default(0),
    disputeReason: text("dispute_reason"),
    disputedAt: timestamp("disputed_at", { withTimezone: true }),
    disputeResponse: text("dispute_response"),
    returnReason: text("return_reason"),
    depositHeldPaise: bigint("deposit_held_paise", { mode: "number" }),
    deductionsPaise: bigint("deductions_paise", { mode: "number" }),
    duesOffsetPaise: bigint("dues_offset_paise", { mode: "number" }),
    creditDuePaise: bigint("credit_due_paise", { mode: "number" }),
    refundablePaise: bigint("refundable_paise", { mode: "number" }),
    remainingDuesPaise: bigint("remaining_dues_paise", { mode: "number" }),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    ledgerTransactionId: uuid("ledger_transaction_id"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "settlements_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    foreignKey({
      name: "settlements_resident_fk",
      columns: [table.residentId, table.orgId],
      foreignColumns: [residents.id, residents.orgId],
    }),
    unique("settlements_id_org_key").on(table.id, table.orgId),
    uniqueIndex("settlements_one_live_per_stay")
      .on(table.stayId)
      .where(sql`${table.status} <> 'cancelled'`),
    index("settlements_org_property_status_idx").on(
      table.orgId,
      table.propertyId,
      table.status,
      table.createdAt.desc(),
      table.id,
    ),
    index("settlements_org_resident_idx").on(table.orgId, table.residentId),
    check("settlements_status_valid", oneOf(table.status, SETTLEMENT_STATUS_VALUES)),
  ],
);

/** One itemised deduction of a settlement; insert/delete only while it is editable (trigger). */
export const settlementDeductions = pgTable(
  "settlement_deductions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    settlementId: uuid("settlement_id").notNull(),
    category: text("category", { enum: DEDUCTION_CATEGORY_VALUES }).notNull(),
    description: text("description").notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    evidenceDocumentId: uuid("evidence_document_id"),
    position: integer("position").notNull(),
  },
  (table) => [
    foreignKey({
      name: "settlement_deductions_settlement_fk",
      columns: [table.settlementId, table.orgId],
      foreignColumns: [settlements.id, settlements.orgId],
    }),
    foreignKey({
      name: "settlement_deductions_evidence_fk",
      columns: [table.evidenceDocumentId, table.orgId],
      foreignColumns: [documents.id, documents.orgId],
    }),
    index("settlement_deductions_settlement_idx").on(table.settlementId, table.position),
    check("settlement_deductions_amount_positive", sql`${table.amountPaise} > 0`),
    check("settlement_deductions_category_valid", oneOf(table.category, DEDUCTION_CATEGORY_VALUES)),
  ],
);
export const REFUND_METHOD_VALUES = ["cash", "bank_transfer", "upi"] as const;

/**
 * The one refund of a settlement (F10 AC, ADR-008): `UNIQUE(settlement_id)` is what prevents a
 * duplicate. A record only, never changed or deleted (trigger and grants in the custom migration
 * `checkout_refunds_constraints`, which also holds RLS and the settlement foreign key).
 */
export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    settlementId: uuid("settlement_id").notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    method: text("method", { enum: REFUND_METHOD_VALUES }).notNull(),
    reference: text("reference"),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => user.id),
    recordedRole: text("recorded_role", { enum: ORG_ROLE_VALUES }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    ledgerTransactionId: uuid("ledger_transaction_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
  },
  (table) => [
    foreignKey({
      name: "refunds_settlement_fk",
      columns: [table.settlementId, table.orgId],
      foreignColumns: [settlements.id, settlements.orgId],
    }),
    unique("refunds_settlement_unique").on(table.settlementId),
    unique("refunds_org_idempotency_key").on(table.orgId, table.idempotencyKey),
    check("refunds_amount_positive", sql`${table.amountPaise} > 0`),
    check("refunds_method_valid", oneOf(table.method, REFUND_METHOD_VALUES)),
  ],
);
/* ===== end checkout-and-settlement ===== */

/* ===== feature 12 (bulk-import): batches and rows (appended; see docs/plans/PARALLEL.md) ===== */
// bulk-import

export const IMPORT_KIND_VALUES = [
  "inventory",
  "residents",
  "opening_balances",
  "occupancy",
] as const;
export const IMPORT_STATUS_VALUES = [
  "pending_upload",
  "uploaded",
  "parsing",
  "parsed",
  "mapped",
  "validating",
  "validated",
  "committing",
  "committed",
  "failed",
  "cancelled",
] as const;
export const IMPORT_OUTCOME_VALUES = [
  "pending",
  "valid",
  "invalid",
  "duplicate",
  "exists",
] as const;
export const IMPORT_RESOLUTION_VALUES = ["skip", "create"] as const;

/**
 * One uploaded spreadsheet and where it is in the import (spec bulk-import). Every batch belongs
 * to one property. `storage_key` is internal (`org/<orgId>/<uuid>`) and never exported; the file
 * is deleted from storage once committed or cancelled, the hash stays (a repeat upload is still
 * recognised). `file_sha256` is unique per organisation and kind among batches that were not
 * cancelled (ADR-008). RLS and the grants live in the custom migration `bulk_import_rls`.
 */
export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    kind: text("kind", { enum: IMPORT_KIND_VALUES }).notNull(),
    status: text("status", { enum: IMPORT_STATUS_VALUES }).notNull().default("pending_upload"),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key"),
    fileSha256: text("file_sha256"),
    headers: jsonb("headers"),
    mapping: jsonb("mapping"),
    cutoverDate: date("cutover_date", { mode: "string" }),
    source: text("source"),
    note: text("note"),
    rowCount: integer("row_count").notNull().default(0),
    counts: jsonb("counts"),
    cursorRow: integer("cursor_row").notNull().default(0),
    controlCount: integer("control_count"),
    controlTotalPaise: bigint("control_total_paise", { mode: "number" }),
    lastError: text("last_error"),
    jobId: uuid("job_id").references(() => jobs.id),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdRole: text("created_role", { enum: ORG_ROLE_VALUES }).notNull(),
    createdAt: createdAt(),
    commitStartedAt: timestamp("commit_started_at", { withTimezone: true }),
    committedAt: timestamp("committed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "import_batches_property_fk",
      columns: [table.propertyId, table.orgId],
      foreignColumns: [properties.id, properties.orgId],
    }),
    unique("import_batches_id_org_key").on(table.id, table.orgId),
    uniqueIndex("import_batches_org_kind_hash_key")
      .on(table.orgId, table.kind, table.fileSha256)
      .where(sql`${table.status} <> 'cancelled' and ${table.fileSha256} is not null`),
    index("import_batches_org_created_idx").on(table.orgId, table.createdAt.desc(), table.id),
    check("import_batches_kind_valid", oneOf(table.kind, IMPORT_KIND_VALUES)),
    check("import_batches_status_valid", oneOf(table.status, IMPORT_STATUS_VALUES)),
    check(
      "import_batches_counts_valid",
      sql`${table.rowCount} >= 0 and ${table.cursorRow} >= 0 and ${table.sizeBytes} >= 0`,
    ),
  ],
);

/**
 * One data row of a batch's file (spec bulk-import "import row"): `data` holds the cells by
 * header (an ID number only as its last 4 characters, N6), `norm` the normalised values the
 * dry run produced, `outcome` and `errors` its verdict, `resolution` the reviewer's decision on
 * a duplicate and `target_id` the record the commit created from it.
 */
export const importRows = pgTable(
  "import_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    batchId: uuid("batch_id").notNull(),
    rowNumber: integer("row_number").notNull(),
    data: jsonb("data").notNull(),
    norm: jsonb("norm"),
    outcome: text("outcome", { enum: IMPORT_OUTCOME_VALUES }).notNull().default("pending"),
    errors: jsonb("errors")
      .notNull()
      .default(sql`'[]'::jsonb`),
    resolution: text("resolution", { enum: IMPORT_RESOLUTION_VALUES }),
    targetId: uuid("target_id"),
    committedAt: timestamp("committed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "import_rows_batch_fk",
      columns: [table.batchId, table.orgId],
      foreignColumns: [importBatches.id, importBatches.orgId],
    }),
    unique("import_rows_batch_row_key").on(table.batchId, table.rowNumber),
    index("import_rows_batch_outcome_idx").on(table.batchId, table.outcome, table.rowNumber),
    check("import_rows_outcome_valid", oneOf(table.outcome, IMPORT_OUTCOME_VALUES)),
    check(
      "import_rows_resolution_valid",
      sql`${table.resolution} is null or ${oneOf(table.resolution, IMPORT_RESOLUTION_VALUES)}`,
    ),
    check("import_rows_row_number_valid", sql`${table.rowNumber} >= 1`),
  ],
);
/* ===== end feature 12 (bulk-import) ===== */
