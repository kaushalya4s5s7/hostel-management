import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";
import { rlsHelpersNotPinned, tablesMissingRls } from "../support/rls-catalogue";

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
  it("only src/server/db/tenant.ts mentions app.org_id, app.user_id or set_config", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const offenders = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) =>
        /app\.org_id|app\.user_id|set_config/.test(readFileSync(`src/${file}`, "utf8")),
      )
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

  // AC9 + ADR-005 amendment (review of identity-and-access-04): every policy calls these, so a
  // widened body would open every tenant table without changing a policy.
  it("app_current_org() and app_current_user() are exactly as pinned", async () => {
    expect(await rlsHelpersNotPinned(app)).toEqual([]);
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

  // AC8 (identity-and-access-04): the own-row read policy is admitted only exactly as pinned:
  // read-only, on a table that has one, with the pinned predicate.
  it("admits an own_memberships policy only exactly as pinned", async () => {
    const own = "app_current_org() IS NULL AND org_id IS NULL";
    const printed = "((app_current_org() IS NULL) AND (org_id IS NULL))";
    const tenant = (table: string) => [
      `create table rls_probe.${table} (org_id uuid)`,
      `alter table rls_probe.${table} enable row level security`,
      `alter table rls_probe.${table} force row level security`,
      `create policy tenant_isolation on rls_probe.${table}
         using (org_id = app_current_org()) with check (org_id = app_current_org())`,
    ];
    await admin.query("drop schema if exists rls_probe cascade");
    await admin.query("create schema rls_probe");
    for (const statement of [
      ...tenant("own_ok"),
      `create policy own_memberships on rls_probe.own_ok for select using (${own})`,
      ...tenant("own_wider"),
      `create policy own_memberships on rls_probe.own_wider for select using (true)`,
      ...tenant("own_for_all"),
      `create policy own_memberships on rls_probe.own_for_all using (${own}) with check (${own})`,
      ...tenant("own_not_listed"),
      `create policy own_memberships on rls_probe.own_not_listed for select using (${own})`,
      ...tenant("own_to_role"),
      `create policy own_memberships on rls_probe.own_to_role for select to app_rw using (${own})`,
    ]) {
      await admin.query(statement);
    }
    const allowed = {
      own_ok: printed,
      own_wider: printed,
      own_for_all: printed,
      own_to_role: printed,
    };
    try {
      expect(await tablesMissingRls(admin, "rls_probe", allowed)).toEqual([
        "rls_probe.own_for_all",
        "rls_probe.own_not_listed",
        "rls_probe.own_to_role",
        "rls_probe.own_wider",
      ]);
    } finally {
      await admin.query("drop schema rls_probe cascade");
    }
  });

  // Review of identity-and-access-04: a CREATE OR REPLACE that widens a helper fails the check.
  // Each variant runs in a transaction that is rolled back, so the real functions never change.
  it("reports an RLS helper replaced with a widened body or attributes", async () => {
    const userBody = "NULLIF(pg_catalog.current_setting('app.user_id', true), '')";
    const replaceUser = (body: string, attributes = "STABLE PARALLEL SAFE") =>
      `create or replace function public.app_current_user() returns pg_catalog.text
         language sql ${attributes} as $$ ${body} $$`;
    const variants = [
      replaceUser("SELECT pg_catalog.current_setting('app.user_id', true)"),
      replaceUser(`SELECT COALESCE(${userBody}, 'anyone')`),
      replaceUser(`SELECT ${userBody}`, "STABLE PARALLEL SAFE SECURITY DEFINER"),
      replaceUser(`SELECT ${userBody}`, "VOLATILE"),
      `create or replace function public.app_current_org() returns pg_catalog.uuid
         language sql stable parallel safe as $$ SELECT NULL::pg_catalog.uuid $$`,
    ];
    for (const variant of variants) {
      await admin.query("begin");
      try {
        expect(await rlsHelpersNotPinned(admin)).toEqual([]);
        await admin.query(variant);
        const name = /public\.(app_current_\w+)/.exec(variant)?.[1];
        expect(await rlsHelpersNotPinned(admin), variant).toEqual([`public.${name}`]);
      } finally {
        await admin.query("rollback");
      }
    }
    expect(await rlsHelpersNotPinned(admin)).toEqual([]);
  });
});
