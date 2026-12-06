import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { testDatabaseUrl } from "./database";

/**
 * Once per test run: empty the test database and apply every committed migration, so each run
 * proves the migrations build the schema from nothing (AC8).
 */
export default async function setup(): Promise<void> {
  const client = new Client({ connectionString: testDatabaseUrl(), connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
  } catch {
    throw new Error(
      "Test database unreachable. Start it with `docker compose up -d --wait` " +
        "(or set TEST_DATABASE_URL).",
    );
  }
  try {
    await client.query("drop schema if exists drizzle cascade");
    await client.query("drop schema if exists public cascade");
    await client.query("create schema public");
    await migrate(drizzle({ client }), { migrationsFolder: "drizzle" });
  } finally {
    await client.end();
  }
}
