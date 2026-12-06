import "server-only";
import { pool } from "../db/client";
import { checkDatabase, READY_TIMEOUT_MS } from "../db/health";

export type Readiness =
  | { ready: true; checks: { database: "ok" } }
  | { ready: false; checks: { database: "failed" }; error: unknown };

/** Every dependency `/api/ready` reports on (doc 03 §3.4). Storage joins in feature 3. */
export async function checkReadiness(): Promise<Readiness> {
  const database = await checkDatabase(pool(), READY_TIMEOUT_MS);
  return database.ok
    ? { ready: true, checks: { database: "ok" } }
    : { ready: false, checks: { database: "failed" }, error: database.error };
}
