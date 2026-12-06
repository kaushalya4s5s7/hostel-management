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
  it("app_rw owns no table, view, sequence or schema", async () => {
    const { rows } = await app.query<{ owned: string }>(
      `select (select count(*) from pg_class where relowner = r.oid)
            + (select count(*) from pg_namespace where nspowner = r.oid) as owned
         from pg_roles r where r.rolname = 'app_rw'`,
    );
    expect(Number(rows[0]?.owned)).toBe(0);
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
});

describe("the RLS catalogue check itself", () => {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  beforeAll(() => admin.connect());
  afterAll(() => admin.end());

  // AC9: the check must fail when RLS is missing, not enabled-only, or not forced.
  it("reports a table that lacks RLS, lacks FORCE, or lacks a policy", async () => {
    await admin.query("create schema if not exists rls_probe");
    await admin.query(
      "drop table if exists rls_probe.no_rls, rls_probe.not_forced, rls_probe.no_policy",
    );
    await admin.query("create table rls_probe.no_rls (org_id uuid)");
    await admin.query("create table rls_probe.not_forced (org_id uuid)");
    await admin.query("alter table rls_probe.not_forced enable row level security");
    await admin.query(
      "create policy p on rls_probe.not_forced using (org_id is not null) with check (true)",
    );
    await admin.query("create table rls_probe.no_policy (org_id uuid)");
    await admin.query("alter table rls_probe.no_policy enable row level security");
    await admin.query("alter table rls_probe.no_policy force row level security");
    try {
      expect(await tablesMissingRls(admin, "rls_probe")).toEqual([
        "rls_probe.no_policy",
        "rls_probe.no_rls",
        "rls_probe.not_forced",
      ]);
    } finally {
      await admin.query("drop schema rls_probe cascade");
    }
  });
});
