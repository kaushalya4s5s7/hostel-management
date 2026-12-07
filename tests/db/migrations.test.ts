import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDatabaseUrl as testDatabaseUrl } from "../support/database";
import { RESET_SENTINEL } from "../support/global-setup";

/**
 * The global setup (tests/support/global-setup.ts) drops everything in the test database and
 * applies every committed migration; these tests check the result.
 */
describe("committed migrations on an empty database", () => {
  const client = new Client({ connectionString: testDatabaseUrl() });
  beforeAll(() => client.connect());
  afterAll(() => client.end());

  // AC8
  it("recorded every migration file as applied", async () => {
    const { readdirSync } = await import("node:fs");
    const files = readdirSync("drizzle").filter((name) => name.endsWith(".sql"));
    const { rows } = await client.query<{ count: string }>(
      "select count(*)::text as count from drizzle.__drizzle_migrations",
    );
    expect(files.length).toBeGreaterThan(0);
    expect(Number(rows[0]?.count)).toBe(files.length);
  });

  // AC8: the previous run's teardown left a sentinel table; it must be gone, which proves the
  // database was emptied before the migrations ran (review of foundation-05).
  it("started from an empty database", async () => {
    const { rows } = await client.query<{ name: string | null }>(
      "select to_regclass($1)::text as name",
      [`public.${RESET_SENTINEL}`],
    );
    expect(rows[0]?.name).toBeNull();
  });

  // AC8
  it("created exactly the tables the schema defines", async () => {
    const { rows } = await client.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`,
    );
    const existing = [
      "account",
      "announcement_properties",
      "announcements",
      "audit_log",
      "auth_throttles",
      "beds",
      "blocks",
      "captured_mail",
      "documents",
      "email_deliveries",
      "floors",
      "invitations",
      "membership_properties",
      "memberships",
      "notification_preferences",
      "notifications",
      "org_exports",
      "organizations",
      "plans",
      "platform_roles",
      "properties",
      "rate_cards",
      "rate_limit",
      "residents",
      "room_types",
      "rooms",
      "scheduled_announcements",
      "session",
      "stays",
      "subscriptions",
      "support_access_grants",
      "support_cases",
      "support_messages",
      "tasks",
      "ticket_events",
      "tickets",
      "two_factor",
      "user",
      "verification",
    ];
    // billing: the tables of feature 5, one entry per ticket (kept apart so merges are a union).
    const billingTables = [
      "billing_settings",
      "charge_templates",
      "invoice_corrections",
      "cycle_runs",
      "invoice_lines",
      "invoice_sequences",
      "invoices",
      "jobs",
      "ledger_entries",
      "ledger_transactions",
      "stay_charges",
    ];
    // payments-and-ledger: one entry per ticket that adds a table.
    const paymentsTables = [
      "payment_allocations",
      "payment_events",
      "payments",
      "provider_settlements",
      "receipt_sequences",
    ];
    // dashboard-and-reports
    const dashboardTables = ["expenses", "report_exports"];
    // checkout-and-settlement (wave 7 track C)
    const checkoutTables = ["notices", "refunds", "settlement_deductions", "settlements"];
    // bulk-import
    const importTables = ["import_batches", "import_rows"];
    expect(rows.map((row) => row.table_name)).toEqual(
      [
        ...existing,
        ...billingTables,
        ...paymentsTables,
        ...dashboardTables,
        ...checkoutTables,
        ...importTables,
      ].sort(),
    );
  });

  // AC8
  it("created the organizations table", async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'organizations' order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual([
      "id",
      "name",
      "slug",
      "created_at",
      "is_demo",
    ]);
  });

  // The tenancy root's own invariants (review of foundation-05).
  it.each([
    ["an upper-case slug", "Bad-Slug", "Name"],
    ["a slug with spaces", "bad slug", "Name"],
    ["a slug with a trailing hyphen", "bad-", "Name"],
    ["a blank name", "good-slug", "   "],
  ])("rejects %s", async (_label, slug, name) => {
    await expect(
      client.query("insert into organizations (name, slug) values ($1, $2)", [name, slug]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects a duplicate slug", async () => {
    const slug = `dup-${Date.now()}`;
    await client.query("insert into organizations (name, slug) values ('A', $1)", [slug]);
    await expect(
      client.query("insert into organizations (name, slug) values ('B', $1)", [slug]),
    ).rejects.toMatchObject({ code: "23505" });
  });
});
