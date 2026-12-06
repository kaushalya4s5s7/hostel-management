import { defineConfig } from "drizzle-kit";

/**
 * Migrations are generated from `src/server/db/schema.ts` into `drizzle/` and committed
 * (ADR-003). `drizzle-kit generate` needs no database; `migrate` uses `DATABASE_URL`.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
  verbose: true,
});
