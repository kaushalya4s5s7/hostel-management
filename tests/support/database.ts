/**
 * The database integration tests use. Locally: the compose container's `hostel_test`
 * (compose.yaml; a local-only credential). CI sets TEST_DATABASE_URL to its service container.
 */
export function testDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5433/hostel_test";
}
