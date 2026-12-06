import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env";
import { READY_TIMEOUT_MS } from "./health";
import * as schema from "./schema";
import { connectionOptions } from "./tls";

export type Database = NodePgDatabase<typeof schema>;

/** Fail a connection attempt within the readiness bound instead of queueing (doc 06 §6.3). */
const CONNECT_TIMEOUT_MS = READY_TIMEOUT_MS;
/** Client-side margin over the server's statement_timeout, for a database that stops answering. */
const QUERY_TIMEOUT_MARGIN_MS = 1000;

// One pool per server instance, kept across dev hot reloads (doc 02 §2.5: max DB_POOL_MAX).
const globalForDb = globalThis as unknown as { hostelPool?: Pool; hostelDb?: Database };

export function pool(): Pool {
  const config = env();
  // A statement that runs too long is cancelled by the server; a database that stops answering
  // is abandoned by the client, so a hung connection can't hold a pool slot forever.
  globalForDb.hostelPool ??= new Pool({
    // sslmode=verify-full → TLS verified against the pinned RDS CAs (AC18).
    ...connectionOptions(config.DATABASE_URL),
    max: config.DB_POOL_MAX,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
    query_timeout: config.DB_STATEMENT_TIMEOUT_MS + QUERY_TIMEOUT_MARGIN_MS,
    idleTimeoutMillis: 30_000,
  });
  return globalForDb.hostelPool;
}

export function db(): Database {
  globalForDb.hostelDb ??= drizzle({ client: pool(), schema });
  return globalForDb.hostelDb;
}
