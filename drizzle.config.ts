import { defineConfig } from "drizzle-kit";
import { pgCredentials } from "./src/server/db/tls";

const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? "";

/**
 * Migrations are generated from `src/server/db/schema.ts` into `drizzle/` and committed
 * (ADR-003). `generate` needs no database; `migrate` connects as the owner role `migrator`
 * through MIGRATION_DATABASE_URL (ADR-005), never as the app's `app_rw`. Never `push`: RLS
 * policies live in custom migrations the snapshot doesn't know about.
 *
 * With `sslmode=verify-full` (RDS) the migration verifies the server against the pinned RDS CAs,
 * exactly like the app (AC18).
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: migrationUrl ? pgCredentials(migrationUrl) : { url: "" },
  strict: true,
  verbose: true,
});
