import { defineConfig, devices } from "@playwright/test";
import { appDatabaseUrl } from "./tests/support/database";

const PORT = Number(process.env.E2E_PORT ?? 3100);

/**
 * End-to-end tests run against a production build (`next build && next start`), connected as
 * app_rw to the test database that `pnpm test` migrates (tests/support/global-setup.ts).
 */
export default defineConfig({
  testDir: "e2e",
  // Same reset as `pnpm test`: empty test database, roles, every migration.
  globalSetup: "./tests/support/global-setup.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm build && pnpm start --port ${PORT} --hostname 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: appDatabaseUrl(),
      APP_ENV: "test",
      LOG_LEVEL: "warn",
      // A fixed test-only value (CI may override it); never a production secret.
      BETTER_AUTH_SECRET:
        process.env.BETTER_AUTH_SECRET ?? "playwright-only-better-auth-secret-not-a-secret",
      BETTER_AUTH_URL: `http://127.0.0.1:${PORT}`,
      // Hermetic: `next start` also reads the developer's .env.local, whose demo and backend
      // choices must not leak into the suite. The process environment wins over .env files.
      DEMO_MODE: "false",
      MAIL_BACKEND: "capture",
      STORAGE_BACKEND: "local",
    },
  },
});
