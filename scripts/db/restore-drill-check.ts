/**
 * The check of a restore drill (scripts/restore-drill.sh): connects to the live database and to
 * the restored copy over verified TLS and compares figures that row-level security does not
 * hide from the migration role. The live URL comes on standard input and the copy's host as the
 * first argument; it prints figures only, never a URL. Exit 0 when the copy matches, 1 otherwise.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { connectionOptions } from "../../src/server/db/tls.ts";

const liveUrl = readFileSync(0, "utf8").trim();
const drillHost = process.argv[2] ?? "";
if (!liveUrl || !drillHost) {
  console.error("Give the copy's host as the argument and the live URL on standard input.");
  process.exit(1);
}
const drillUrl = new URL(liveUrl);
drillUrl.hostname = drillHost;

const CHECKS: Record<string, string> = {
  "migrations applied": "select count(*)::text as v from drizzle.__drizzle_migrations",
  "tables in public": "select count(*)::text as v from pg_tables where schemaname = 'public'",
  "row-level security policies": "select count(*)::text as v from pg_policies",
  triggers: "select count(*)::text as v from pg_trigger where not tgisinternal",
  "user accounts": 'select count(*)::text as v from "user"',
  "newest account created": "select coalesce(max(created_at)::text, 'none') as v from \"user\"",
};

async function figures(url: string): Promise<Record<string, string>> {
  const client = new pg.Client({ ...connectionOptions(url), connectionTimeoutMillis: 15_000 });
  await client.connect();
  try {
    const tls = await client.query<{ ssl: boolean }>(
      "select ssl from pg_stat_ssl where pid = pg_backend_pid()",
    );
    const out: Record<string, string> = { "connection uses TLS": String(tls.rows[0]?.ssl) };
    for (const [name, query] of Object.entries(CHECKS)) {
      out[name] = (await client.query<{ v: string }>(query)).rows[0]?.v ?? "";
    }
    return out;
  } finally {
    await client.end();
  }
}

const live = await figures(liveUrl);
const drill = await figures(drillUrl.toString());
let same = true;
for (const name of Object.keys(live)) {
  const ok = live[name] === drill[name];
  same &&= ok;
  console.log(`${ok ? "ok   " : "DIFF "} ${name}: live ${live[name]} · restored ${drill[name]}`);
}
process.exit(same ? 0 : 1);
