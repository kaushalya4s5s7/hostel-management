import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDatabaseUrl as testDatabaseUrl } from "../support/database";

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

  // AC8
  it("created the organizations table", async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'organizations' order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual(["id", "name", "slug", "created_at"]);
  });
});
