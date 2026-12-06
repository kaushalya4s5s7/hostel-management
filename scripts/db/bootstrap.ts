/**
 * Create or update the two database roles of ADR-005, idempotently. Run once per database by
 * an administrator connection (local superuser, or the RDS master user), before migrations.
 *
 *   node scripts/db/bootstrap.ts
 *
 * Reads DATABASE_ADMIN_URL, MIGRATOR_PASSWORD, APP_RW_PASSWORD, all required (no defaults: a
 * localhost URL can be a tunnel to a real database).
 *
 * - `migrator` owns the schema objects; migrations run as it.
 * - `app_rw` is what the app connects as: owns nothing, cannot bypass RLS. Its table privileges
 *   come from the migrations (default privileges granted by `migrator`).
 *
 * BYPASSRLS / SUPERUSER are never specified: new roles default to off, and only a true
 * superuser may set either attribute (the RDS master is not one), so `verifyRoles` checks
 * them afterwards and fails instead of reporting success.
 *
 * Known limit: CREATE/ALTER ROLE carries the password in the statement, which a server with
 * `log_statement = ddl` would log. RDS logs are private to the account (doc 10 §10.8.1).
 */
import pg from "pg";
import { connectionOptions } from "../../src/server/db/tls.ts";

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
  await verifyRoles(client);
}

/**
 * Fail if any role can escalate: superuser, BYPASSRLS, replication, or membership of another
 * role (which would inherit its privileges, e.g. the owner's).
 */
export async function verifyRoles(
  client: pg.Client,
  roles: readonly string[] = [MIGRATOR, APP_RW],
): Promise<void> {
  const problems: string[] = [];
  for (const role of roles) {
    const { rows } = await client.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolreplication: boolean;
      member_of: string[];
    }>(
      `select r.rolsuper, r.rolbypassrls, r.rolreplication,
              coalesce(array_agg(g.rolname::text) filter (where g.rolname is not null), '{}'::text[]) as member_of
         from pg_roles r
         left join pg_auth_members m on m.member = r.oid
         left join pg_roles g on g.oid = m.roleid
        where r.rolname = $1
        group by r.rolsuper, r.rolbypassrls, r.rolreplication`,
      [role],
    );
    const row = rows[0];
    if (!row) {
      problems.push(`${role}: missing`);
      continue;
    }
    if (row.rolsuper) problems.push(`${role}: superuser`);
    if (row.rolbypassrls) problems.push(`${role}: bypassrls`);
    if (row.rolreplication) problems.push(`${role}: replication`);
    for (const group of row.member_of) problems.push(`${role}: member of ${group}`);
  }
  if (problems.length > 0) {
    throw new Error(`unsafe database roles (fix as a superuser): ${problems.join("; ")}`);
  }
}

export function bootstrapOptionsFromEnv(
  source: Record<string, string | undefined>,
): BootstrapOptions & { url: string } {
  const url = source.DATABASE_ADMIN_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL is required");
  const migratorPassword = source.MIGRATOR_PASSWORD;
  const appPassword = source.APP_RW_PASSWORD;
  if (!migratorPassword || !appPassword) {
    throw new Error("MIGRATOR_PASSWORD and APP_RW_PASSWORD are required");
  }
  return { url, migratorPassword, appPassword };
}

async function main(): Promise<void> {
  // Each variable named explicitly, so the .env.example test can find it.
  const { url, ...options } = bootstrapOptionsFromEnv({
    DATABASE_ADMIN_URL: process.env.DATABASE_ADMIN_URL,
    MIGRATOR_PASSWORD: process.env.MIGRATOR_PASSWORD,
    APP_RW_PASSWORD: process.env.APP_RW_PASSWORD,
  });
  // sslmode=verify-full (RDS) → verified TLS with the pinned CAs, as in the app.
  const client = new pg.Client({ ...connectionOptions(url), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await bootstrapRoles(client, options);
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
