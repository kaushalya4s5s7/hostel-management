import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { TEST_RUN_LOCK_SQL } from "../support/global-setup";
import { adminDatabaseUrl } from "../support/database";

// R53: a second test run on the same database would drop the schema under this one. The global
// setup holds an advisory lock for the whole run, so another run's setup cannot take it.
describe("test run lock", () => {
  it("is held by this run, so a second run on the same database stops before its reset", async () => {
    const other = new Client({ connectionString: adminDatabaseUrl() });
    await other.connect();
    try {
      const { rows } = await other.query<{ ok: boolean }>(
        `select pg_try_advisory_lock(${TEST_RUN_LOCK_SQL}) as ok`,
      );
      expect(rows[0]?.ok).toBe(false);
    } finally {
      await other.end();
    }
  });
});
