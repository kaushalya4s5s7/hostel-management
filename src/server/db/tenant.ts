import "server-only";
import { sql } from "drizzle-orm";
import { db, type Database } from "./client";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What `withTenant` needs from the request context (feature 1's `Ctx` satisfies it). */
export interface TenantScope {
  orgId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` in one transaction scoped to an organisation (ADR-005, layer 2). The first statement
 * sets `app.org_id` transaction-locally, so RLS policies see only that organisation's rows and
 * the setting disappears at commit or rollback: a pooled connection never carries it further.
 */
export async function withTenant<T>(
  scope: TenantScope,
  fn: (tx: Transaction) => Promise<T>,
  database: Database = db(),
): Promise<T> {
  if (!UUID.test(scope.orgId)) throw new Error("withTenant: invalid organisation id");
  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${scope.orgId}, true)`);
    return fn(tx);
  });
}
