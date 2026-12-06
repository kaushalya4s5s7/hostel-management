import type { ConnectionOptions } from "node:tls";
// Explicit extension: scripts/db/bootstrap.ts runs this file under plain Node.
import { RDS_CA_BUNDLE } from "./rds-ca.ts";

/**
 * TLS for database connections (ADR-002, doc 10 §10.8.1). Production URLs carry
 * `sslmode=verify-full`: the server certificate must chain to the pinned Amazon RDS roots and
 * name the host we dialled. A URL without `sslmode` is the local Docker database (no TLS).
 *
 * pg would otherwise read `sslmode` itself, treat require/prefer/verify-ca as aliases and look
 * for a CA *file*, which may not exist in the deployed bundle; so the CA travels in code.
 *
 * No `server-only` import: drizzle.config.ts and scripts/db use this too.
 */
export interface TlsConnection {
  connectionString: string;
  ssl?: ConnectionOptions;
}

const VERIFIED: ConnectionOptions = { ca: RDS_CA_BUNDLE, rejectUnauthorized: true };

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function requiresVerifiedTls(url: string): boolean {
  return parse(url)?.searchParams.get("sslmode") === "verify-full";
}

/** Pool options for a connection URL. Errors never include the URL (it holds a password). */
export function connectionOptions(url: string): TlsConnection {
  const parsed = parse(url);
  const mode = parsed?.searchParams.get("sslmode");
  if (!parsed || mode === null || mode === undefined) return { connectionString: url };
  if (mode !== "verify-full") {
    throw new Error("database URL: sslmode must be verify-full (or absent for a local database)");
  }
  // An explicit CA file is honoured as given; pg reads it.
  if (parsed.searchParams.has("sslrootcert")) return { connectionString: url };

  parsed.searchParams.delete("sslmode");
  return { connectionString: parsed.toString(), ssl: VERIFIED };
}

export interface PgCredentials {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl?: ConnectionOptions;
}

/** Field-by-field credentials (drizzle-kit's `dbCredentials`), with the same TLS rules. */
export function pgCredentials(url: string): PgCredentials {
  const { connectionString, ssl } = connectionOptions(url);
  const parsed = new URL(connectionString);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 5432,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    ...(ssl ? { ssl } : {}),
  };
}
