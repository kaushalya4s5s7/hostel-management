import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { db, type Database } from "./client";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What `withTenant` needs from the request context (feature 1's `Ctx` satisfies it). */
export interface TenantScope {
  orgId: string;
}

/**
 * Marks the async call tree inside a withTenant or withUser callback, to refuse nesting in any
 * form: one transaction serves one organisation, or one user's own access rows, never both.
 */
const activeScope = new AsyncLocalStorage<string>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Better Auth's user ids: random alphanumerics (and our test ids with hyphens). */
const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

const NESTED = "withTenant/withUser cannot be nested: one transaction serves one organisation";

/** Optional transaction settings (the organisation export reads one consistent snapshot). */
export interface TenantOptions {
  /** `read only`: the transaction can't write, and never blocks a writer. */
  readOnly?: boolean;
  isolation?: "read committed" | "repeatable read" | "serializable";
}

/**
 * Run `fn` in one transaction scoped to an organisation (ADR-005, layer 2). The first statement
 * sets `app.org_id` transaction-locally, so RLS policies see only that organisation's rows and
 * the setting disappears at commit or rollback: a pooled connection never carries it further.
 *
 * Nesting is refused: an inner call would run in a savepoint whose transaction-local setting
 * outlives it, silently switching the rest of the outer transaction to another organisation.
 * A nested call on the pool would instead open a second connection: not atomic with the outer
 * work, and a pool-exhaustion deadlock under load. Both are refused: in-process by an
 * AsyncLocalStorage marker, and in the database by the statement that sets the organisation
 * (which also refuses while a user is set by withUser). One request, one organisation.
 * `database` is for tests; pass a pool, never a transaction. `options` sets read-only mode
 * and the isolation level, which the database applies before the first statement.
 */
export async function withTenant<T>(
  scope: TenantScope,
  fn: (tx: Transaction) => Promise<T>,
  database: Database = db(),
  options: TenantOptions = {},
): Promise<T> {
  if (!UUID.test(scope.orgId)) throw new Error("withTenant: invalid organisation id");
  if (activeScope.getStore() !== undefined) throw new Error(NESTED);
  return database.transaction(async (tx) => {
    // Sets the organisation only if neither an organisation nor a user is set yet.
    const { rows } = await tx.execute<{ org: string | null }>(
      sql`select case when coalesce(current_setting('app.org_id', true), '') = ''
                       and coalesce(current_setting('app.user_id', true), '') = ''
                      then set_config('app.org_id', ${scope.orgId}, true) end as org`,
    );
    if (rows[0]?.org !== scope.orgId) throw new Error(NESTED);
    return activeScope.run(`org:${scope.orgId}`, () => fn(tx));
  }, transactionConfig(options));
}

function transactionConfig(options: TenantOptions) {
  return {
    ...(options.readOnly ? { accessMode: "read only" as const } : {}),
    ...(options.isolation ? { isolationLevel: options.isolation } : {}),
  };
}

/**
 * Run `fn` in one READ ONLY transaction that may read the given user's own access rows
 * (memberships and their property scope) across organisations, and nothing else behind RLS
 * (ADR-005 amendment, identity-and-access-04). It sets `app.user_id` transaction-locally; the
 * `own_memberships` policies admit rows of that user only while no organisation is set, so
 * this never widens a tenant transaction. For the organisation picker, the landing, getCtx()
 * and the password policy. Same nesting rules as withTenant.
 */
export async function withUser<T>(
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
  database: Database = db(),
): Promise<T> {
  if (!USER_ID.test(userId)) throw new Error("withUser: invalid user id");
  if (activeScope.getStore() !== undefined) throw new Error(NESTED);
  return database.transaction(
    async (tx) => {
      const { rows } = await tx.execute<{ user: string | null }>(
        sql`select case when coalesce(current_setting('app.org_id', true), '') = ''
                         and coalesce(current_setting('app.user_id', true), '') = ''
                        then set_config('app.user_id', ${userId}, true) end as user`,
      );
      if (rows[0]?.user !== userId) throw new Error(NESTED);
      return activeScope.run(`user:${userId}`, () => fn(tx));
    },
    { accessMode: "read only" },
  );
}

/**
 * Marks the current transaction as the organisation purge (transaction-local). Database triggers
 * let only a flagged transaction write the purge's placeholders into otherwise immutable text
 * (scheduled announcements, expenses). Here because this module alone sets session settings
 * (ADR-005).
 */
export async function markPurging(tx: Transaction): Promise<void> {
  await tx.execute(sql`select set_config('app.purging', 'on', true)`);
}
