// Exit 0 if the test database (admin URL) answers within 3 s, 1 otherwise. Used by scripts/verify.sh.
import pg from "pg";

const url =
  process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5433/hostel_test";
const client = new pg.Client({
  connectionString: url,
  connectionTimeoutMillis: 3000,
  query_timeout: 3000,
});
try {
  await client.connect();
  await client.query("select 1");
  await client.end();
} catch {
  process.exit(1);
}
