import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { db, type Database } from "./client";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What `withTenant` needs from the request context (feature 1's `Ctx` satisfies it). */
export interface TenantScope {
  orgId: string;
}

/** Marks the async call tree inside a withTenant callback, to refuse nesting in any form. */
const activeTenant = new AsyncLocalStorage<string>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` in one transaction scoped to an organisation (ADR-005, layer 2). The first statement
 * sets `app.org_id` transaction-locally, so RLS policies see only that organisation's rows and
 * the setting disappears at commit or rollback: a pooled connection never carries it further.
 *
 * Nesting is refused: an inner call would run in a savepoint whose transaction-local setting
 * outlives it, silently switching the rest of the outer transaction to another organisation.
 * A nested call on the pool would instead open a second connection: not atomic with the outer
 * work, and a pool-exhaustion deadlock under load. Both are refused: in-process by an
 * AsyncLocalStorage marker, and in the database by the statement that sets the organisation.
 * One request, one organisation. `database` is for tests; pass a pool, never a transaction.
 */
export async function withTenant<T>(
  scope: TenantScope,
  fn: (tx: Transaction) => Promise<T>,
  database: Database = db(),
): Promise<T> {
  if (!UUID.test(scope.orgId)) throw new Error("withTenant: invalid organisation id");
  if (activeTenant.getStore() !== undefined) {
    throw new Error("withTenant cannot be nested: one transaction serves one organisation");
  }
  return database.transaction(async (tx) => {
    // Sets the organisation only if none is set yet; returns null when nested.
    const { rows } = await tx.execute<{ org: string | null }>(
      sql`select case when coalesce(current_setting('app.org_id', true), '') = ''
                      then set_config('app.org_id', ${scope.orgId}, true) end as org`,
    );
    if (rows[0]?.org !== scope.orgId) {
      throw new Error("withTenant cannot be nested: one transaction serves one organisation");
    }
    return activeTenant.run(scope.orgId, () => fn(tx));
  });
}
