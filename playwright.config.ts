import { defineConfig, devices } from "@playwright/test";
// Pure string building from env: needs no database connection, so live mode may import it.
import { appDatabaseUrl } from "./tests/support/database";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const LIVE_URL = process.env.E2E_BASE_URL;

/**
 * Live mode (`E2E_BASE_URL` set, `pnpm test:e2e:live`): the suite in `e2e/live/` drives an
 * already deployed site: no web server, no database, no retries. One setup project signs in
 * once per demo role; the specs reuse those storage states.
 */
const live = defineConfig({
  testDir: "e2e/live",
  // The journeys write into the shared demo: the run ends with a forced demo reset.
  globalTeardown: "./e2e/live/global-teardown.ts",
  fullyParallel: false,
  workers: 2,
  forbidOnly: true,
  retries: 0,
  timeout: 90_000,
  reporter: "list",
  use: { baseURL: LIVE_URL, trace: "retain-on-failure" },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "live",
      testIgnore: /auth\.setup\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});

const local = () => {
  /**
   * End-to-end tests run against a production build (`next build && next start`), connected as
   * app_rw to the test database that `pnpm test` migrates (tests/support/global-setup.ts).
   */
  return defineConfig({
    testDir: "e2e",
    testIgnore: "live/**",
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
};

export default LIVE_URL ? live : local();
