import { defineConfig } from "drizzle-kit";

/**
 * Migrations are generated from `src/server/db/schema.ts` into `drizzle/` and committed
 * (ADR-003). `generate` needs no database; `migrate` connects as the owner role `migrator`
 * through MIGRATION_DATABASE_URL (ADR-005), never as the app's `app_rw`. Never `push`: RLS
 * policies live in custom migrations the snapshot doesn't know about.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.MIGRATION_DATABASE_URL ?? "" },
  strict: true,
  verbose: true,
});
