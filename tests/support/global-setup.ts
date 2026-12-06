import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { bootstrapRoles } from "../../scripts/db/bootstrap";
import { adminDatabaseUrl, migratorDatabaseUrl, testRolePasswords } from "./database";

/**
 * Once per test run: empty the test database, bootstrap the roles and apply every committed
 * migration as `migrator`, the way a deploy does. Each run proves the migrations build the
 * schema from nothing (AC8) under the production role layout (AC9).
 */
/** Left behind by each run's teardown; the next run's reset must remove it (migrations test). */
export const RESET_SENTINEL = "previous_test_run_sentinel";

export default async function setup(): Promise<() => Promise<void>> {
  const admin = new Client({ connectionString: adminDatabaseUrl(), connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
  } catch {
    throw new Error(
      "Test database unreachable. Start it with `docker compose up -d --wait` " +
        "(or set TEST_DATABASE_ADMIN_URL).",
    );
  }
  try {
    // Never wipe anything but a test database, whatever URL the environment supplies.
    const { rows } = await admin.query<{ db: string }>("select current_database() as db");
    const database = rows[0]?.db ?? "";
    if (!database.endsWith("_test")) {
      throw new Error(`Refusing to reset "${database}": the test database name must end in _test`);
    }
    await admin.query("drop schema if exists drizzle cascade");
    await admin.query("drop schema if exists public cascade");
    await admin.query("create schema public");
    await bootstrapRoles(admin, {
      migratorPassword: testRolePasswords.migrator,
      appPassword: testRolePasswords.app,
    });
  } finally {
    await admin.end();
  }

  const migrator = new Client({ connectionString: migratorDatabaseUrl() });
  await migrator.connect();
  try {
    await migrate(drizzle({ client: migrator }), { migrationsFolder: "drizzle" });
  } finally {
    await migrator.end();
  }

  return async function teardown(): Promise<void> {
    const client = new Client({ connectionString: adminDatabaseUrl() });
    await client.connect();
    try {
      await client.query(`create table if not exists public.${RESET_SENTINEL} (id int)`);
    } finally {
      await client.end();
    }
  };
}
