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
export default async function setup(): Promise<void> {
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
}
