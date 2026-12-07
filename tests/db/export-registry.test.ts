import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXPORT_EXCLUDED, EXPORT_REGISTRY } from "@/server/export/registry";
import type { ExportEntry } from "@/server/export/types";
import { tablesMissingFromRegistry } from "../support/export-catalogue";
import { adminDatabaseUrl } from "../support/database";

/**
 * AC1: every tenant table and column is classified for the organisation export and for purge.
 * Modelled on the RLS catalogue test; the negative cases run on a scratch schema.
 */
describe("export registry covers the schema", () => {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  beforeAll(() => client.connect());
  afterAll(() => client.end());

  // AC1
  it("has no problem on today's schema", async () => {
    expect(
      await tablesMissingFromRegistry(client, "public", EXPORT_REGISTRY, EXPORT_EXCLUDED),
    ).toEqual([]);
  });

  // AC1
  it("registers every tenant table today, and excludes only org_exports with a reason", async () => {
    const { rows } = await client.query<{ table_name: string }>(
      `select c.relname as table_name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p')
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid
                       and a.attname = 'org_id' and not a.attisdropped)`,
    );
    const registered = new Set(
      EXPORT_REGISTRY.flatMap((entry) => (entry.table ? [entry.table] : [])),
    );
    const unclassified = rows
      .map((row) => row.table_name)
      .filter((table) => !registered.has(table) && !(table in EXPORT_EXCLUDED));
    expect(unclassified).toEqual([]);
    for (const [table, reason] of Object.entries(EXPORT_EXCLUDED)) {
      expect(reason.length, table).toBeGreaterThan(10);
    }
    // The file entries that are not tables.
    expect(EXPORT_REGISTRY.some((entry) => entry.file === "people.csv")).toBe(true);
  });

  describe("on a scratch schema", () => {
    const schema = "export_scratch";
    const entry = (over: Partial<ExportEntry> & Record<string, unknown> = {}): ExportEntry =>
      ({
        table: "things",
        file: "things.csv",
        columns: ["id", "org_id", "label"],
        omit: {},
        orderBy: ["id"],
        personal: [],
        purge: { kind: "anonymise", set: {} },
        ...over,
      }) as ExportEntry;

    beforeAll(async () => {
      await client.query(`drop schema if exists ${schema} cascade`);
      await client.query(`create schema ${schema}`);
      await client.query(
        `create table ${schema}.things (id uuid primary key, org_id uuid not null, label text,
                                        secret text)`,
      );
    });
    afterAll(async () => {
      await client.query(`drop schema if exists ${schema} cascade`);
    });

    const check = (registry: ExportEntry[], excluded: Record<string, string> = {}) =>
      tablesMissingFromRegistry(client, schema, registry, excluded);

    // AC1
    it("reports a new tenant table that is neither registered nor excluded", async () => {
      expect(await check([])).toEqual([
        `${schema}.things: tenant table is neither registered nor excluded`,
      ]);
    });

    // AC1
    it("accepts an exclusion with a reason and rejects one without", async () => {
      expect(await check([], { things: "bookkeeping only" })).toEqual([]);
      expect(await check([], { things: " " })).toEqual([
        `${schema}.things: excluded without a reason`,
      ]);
    });

    // AC1
    it("reports a new column that is neither exported nor omitted", async () => {
      expect(await check([entry()])).toEqual([
        `${schema}.things.secret: column is neither exported nor omitted`,
      ]);
      expect(await check([entry({ omit: { secret: "A secret." } })])).toEqual([]);
    });

    // AC1
    it("reports an entry whose table or column does not exist", async () => {
      expect(
        await check([
          entry({ columns: ["id", "org_id", "label", "ghost"], omit: { secret: "s" } }),
        ]),
      ).toContain(`${schema}.things.ghost: column does not exist`);
      expect(await check([entry({ table: "ghost" })])).toContain(
        `${schema}.ghost: registered table does not exist`,
      );
    });

    // AC1
    it("reports a column named twice and an unreasoned omission", async () => {
      const problems = await check([
        entry({ columns: ["id", "org_id", "label", "label"], omit: { secret: " " } }),
      ]);
      expect(problems).toContain(`${schema}.things.label: listed twice in columns`);
      expect(problems).toContain(`${schema}.things.secret: omitted without a reason`);
    });

    // AC1
    it("reports a personal column without a replacement under an anonymise rule", async () => {
      expect(await check([entry({ omit: { secret: "s" }, personal: ["label"] })])).toEqual([
        `${schema}.things.label: personal column has no replacement`,
      ]);
      expect(
        await check([
          entry({
            omit: { secret: "s" },
            personal: ["label"],
            purge: { kind: "anonymise", set: { label: null } },
          }),
        ]),
      ).toEqual([]);
    });

    // AC1
    it("reports a retain rule without a reason", async () => {
      expect(
        await check([entry({ omit: { secret: "s" }, purge: { kind: "retain", reason: "" } })]),
      ).toEqual([`${schema}.things: retain rule without a reason`]);
    });

    it("reports an order that is not a unique key", async () => {
      expect(await check([entry({ omit: { secret: "s" }, orderBy: ["label"] })])).toEqual([
        `${schema}.things: order (label) is not a unique key`,
      ]);
    });
  });
});
