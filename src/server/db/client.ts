import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

/** Fail a connection attempt instead of queueing forever (doc 06 §6.3). */
const CONNECT_TIMEOUT_MS = 3000;

// One pool per server instance, kept across dev hot reloads (doc 02 §2.5: max DB_POOL_MAX).
const globalForDb = globalThis as unknown as { hostelPool?: Pool; hostelDb?: Database };

export function pool(): Pool {
  globalForDb.hostelPool ??= new Pool({
    connectionString: env().DATABASE_URL,
    max: env().DB_POOL_MAX,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
  });
  return globalForDb.hostelPool;
}

export function db(): Database {
  globalForDb.hostelDb ??= drizzle({ client: pool(), schema });
  return globalForDb.hostelDb;
}
