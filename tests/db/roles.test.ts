import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";
import { tablesMissingRls } from "../support/rls-catalogue";

describe("database roles (ADR-005)", () => {
  const app = new Client({ connectionString: appDatabaseUrl() });
  beforeAll(() => app.connect());
  afterAll(() => app.end());

  // AC9
  it("the app connects as app_rw, which is not a superuser and has NOBYPASSRLS", async () => {
    const { rows } = await app.query<{ user: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `select current_user as user, rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(rows[0]).toEqual({ user: "app_rw", rolsuper: false, rolbypassrls: false });
  });

  // AC9
  it("app_rw owns no table, view, sequence, schema, function or type", async () => {
    const { rows } = await app.query<{ owned: string }>(
      `select (select count(*) from pg_class where relowner = r.oid)
            + (select count(*) from pg_namespace where nspowner = r.oid)
            + (select count(*) from pg_proc where proowner = r.oid)
            + (select count(*) from pg_type where typowner = r.oid)
            + (select count(*) from pg_database where datdba = r.oid) as owned
         from pg_roles r where r.rolname = 'app_rw'`,
    );
    expect(Number(rows[0]?.owned)).toBe(0);
  });

  // AC9: no inherited privileges and no way to become the owner.
  it("app_rw belongs to no role and cannot SET ROLE migrator", async () => {
    const { rows } = await app.query<{ n: string }>(
      `select count(*) as n from pg_auth_members m join pg_roles r on r.oid = m.member
        where r.rolname = 'app_rw'`,
    );
    expect(Number(rows[0]?.n)).toBe(0);
    await expect(app.query("set role migrator")).rejects.toThrow(/permission denied/);
  });

  // AC9: app_rw draws ids (USAGE) but has no SELECT/UPDATE on sequences (no setval). The
  // global counter itself stays observable (pg_sequence_last_value, RETURNING id): it reveals
  // total platform volume, never another tenant's rows (ADR-005, accepted).
  it("app_rw cannot select from or reset sequences", async () => {
    await expect(app.query("select last_value from audit_log_id_seq")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("select setval('audit_log_id_seq', 1)")).rejects.toThrow(
      /permission denied/,
    );
  });

  // AC10 (review): only withTenant sets the tenant; app code that called set_config itself
  // could pin an organisation on a pooled connection.
  it("only src/server/db/tenant.ts mentions app.org_id or set_config", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const offenders = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /app\.org_id|set_config/.test(readFileSync(`src/${file}`, "utf8")))
      .filter((file) => file !== "server/db/tenant.ts");
    expect(offenders).toEqual([]);
  });

  // AC9: so it can't create an unprotected table of its own either.
  it("app_rw cannot create tables or change policies", async () => {
    await expect(app.query("create table public.sneaky (org_id uuid)")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("alter table audit_log disable row level security")).rejects.toThrow(
      /must be owner/,
    );
  });

  // AC9
  it("every table with an org_id column has RLS enabled and forced, with a policy", async () => {
    expect(await tablesMissingRls(app)).toEqual([]);
    // The check is meaningful only if tenant tables exist.
    const { rows } = await app.query<{ n: string }>(
      `select count(*) as n from information_schema.columns
        where table_schema = 'public' and column_name = 'org_id'`,
    );
    expect(Number(rows[0]?.n)).toBeGreaterThan(0);
  });

  // AC15 (identity-and-access): the access tables are tenant tables, so the catalogue check
  // above covers them; Better Auth's tables and platform roles are global by design (ADR-005).
  it("memberships, membership_properties and invitations are tenant tables; auth tables are global", async () => {
    const { rows } = await app.query<{ table_name: string }>(
      `select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'org_id'`,
    );
    const tenantTables = rows.map((row) => row.table_name);
    expect(tenantTables).toEqual(
      expect.arrayContaining(["memberships", "membership_properties", "invitations"]),
    );
    for (const global of [
      "user",
      "session",
      "account",
      "verification",
      "two_factor",
      "rate_limit",
      "platform_roles",
    ]) {
      expect(tenantTables).not.toContain(global);
    }
  });
});

describe("the RLS catalogue check itself", () => {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  beforeAll(() => admin.connect());
  afterAll(() => admin.end());

  // AC9: the check must fail for every way a tenant table can be left open.
  it("reports missing RLS, missing FORCE, no policy, a wrong policy, or an extra policy", async () => {
    const policy = (
      table: string,
      name = "tenant_isolation",
      expr = "org_id = app_current_org()",
    ) => `create policy ${name} on rls_probe.${table} using (${expr}) with check (${expr})`;
    const protect = (table: string) => [
      `create table rls_probe.${table} (org_id uuid)`,
      `alter table rls_probe.${table} enable row level security`,
      `alter table rls_probe.${table} force row level security`,
    ];
    await admin.query("drop schema if exists rls_probe cascade");
    await admin.query("create schema rls_probe");
    for (const statement of [
      "create table rls_probe.no_rls (org_id uuid)",
      "create table rls_probe.not_forced (org_id uuid)",
      "alter table rls_probe.not_forced enable row level security",
      policy("not_forced"),
      ...protect("no_policy"),
      ...protect("open_policy"),
      policy("open_policy", "tenant_isolation", "true"),
      ...protect("extra_policy"),
      policy("extra_policy"),
      policy("extra_policy", "everyone", "true"),
      ...protect("ok"),
      policy("ok"),
    ]) {
      await admin.query(statement);
    }
    try {
      expect(await tablesMissingRls(admin, "rls_probe")).toEqual([
        "rls_probe.extra_policy",
        "rls_probe.no_policy",
        "rls_probe.no_rls",
        "rls_probe.not_forced",
        "rls_probe.open_policy",
      ]);
    } finally {
      await admin.query("drop schema rls_probe cascade");
    }
  });
});
