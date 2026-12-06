/**
 * Connection strings for the integration tests. TEST_DATABASE_ADMIN_URL is an administrator on
 * the test database (locally the compose container's superuser; in CI the service container).
 * The role URLs reuse its host and database with the roles' credentials (local defaults from
 * scripts/db/bootstrap.ts, overridable for CI).
 */
const DEFAULT_ADMIN_URL = "postgres://postgres:postgres@127.0.0.1:5433/hostel_test";

export function adminDatabaseUrl(): string {
  return process.env.TEST_DATABASE_ADMIN_URL ?? DEFAULT_ADMIN_URL;
}

function withCredentials(user: string, password: string): string {
  const url = new URL(adminDatabaseUrl());
  url.username = user;
  url.password = password;
  return url.toString();
}

export const testRolePasswords = {
  migrator: process.env.TEST_MIGRATOR_PASSWORD ?? "migrator",
  app: process.env.TEST_APP_RW_PASSWORD ?? "app_rw",
};

/** Migrations run as the owner role. */
export function migratorDatabaseUrl(): string {
  return withCredentials("migrator", testRolePasswords.migrator);
}

/** What the app connects as: no table ownership, no BYPASSRLS. */
export function appDatabaseUrl(): string {
  return withCredentials("app_rw", testRolePasswords.app);
}
