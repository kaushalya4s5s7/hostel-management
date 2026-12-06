/**
 * Create or update the two database roles of ADR-005, idempotently. Run once per database by
 * an administrator connection (local superuser, or the RDS master user), before migrations.
 *
 *   node scripts/db/bootstrap.ts
 *
 * Reads DATABASE_ADMIN_URL, MIGRATOR_PASSWORD, APP_RW_PASSWORD. Against localhost only, the
 * passwords default to the role names (local container, not a secret).
 *
 * - `migrator` owns the schema objects; migrations run as it.
 * - `app_rw` is what the app connects as: owns nothing, cannot bypass RLS. Its table privileges
 *   come from the migrations (default privileges granted by `migrator`).
 *
 * BYPASSRLS / SUPERUSER are never specified: new roles default to off, and only a true
 * superuser may set either attribute (the RDS master is not one). AC9's test checks them.
 */
import pg from "pg";

export const MIGRATOR = "migrator";
export const APP_RW = "app_rw";

export interface BootstrapOptions {
  migratorPassword: string;
  appPassword: string;
}

export async function bootstrapRoles(client: pg.Client, options: BootstrapOptions): Promise<void> {
  const { rows } = await client.query<{ db: string }>("select current_database() as db");
  const database = client.escapeIdentifier(rows[0]?.db ?? "");

  for (const [role, password] of [
    [MIGRATOR, options.migratorPassword],
    [APP_RW, options.appPassword],
  ] as const) {
    const exists = await client.query("select 1 from pg_roles where rolname = $1", [role]);
    const verb = exists.rowCount ? "alter" : "create";
    await client.query(
      `${verb} role ${role} with login nocreatedb nocreaterole password ${client.escapeLiteral(password)}`,
    );
  }

  await client.query(`grant connect on database ${database} to ${MIGRATOR}, ${APP_RW}`);
  // Drizzle keeps its migration journal in its own schema, created by `migrator`.
  await client.query(`grant create on database ${database} to ${MIGRATOR}`);
  await client.query(`grant usage, create on schema public to ${MIGRATOR}`);
  await client.query(`grant usage on schema public to ${APP_RW}`);
  await client.query(`revoke create on schema public from ${APP_RW}`);
}

function isLocal(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL is required");
  const local = isLocal(url);
  const migratorPassword = process.env.MIGRATOR_PASSWORD ?? (local ? MIGRATOR : "");
  const appPassword = process.env.APP_RW_PASSWORD ?? (local ? APP_RW : "");
  if (!migratorPassword || !appPassword) {
    throw new Error("MIGRATOR_PASSWORD and APP_RW_PASSWORD are required for a non-local database");
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await bootstrapRoles(client, { migratorPassword, appPassword });
    console.log("bootstrap: roles migrator and app_rw are ready");
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(`bootstrap failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
