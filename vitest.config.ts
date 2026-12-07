import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      "server-only": fileURLToPath(new URL("./tests/support/server-only.ts", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", "e2e/**", ".next/**"],
    environment: "node",
    globalSetup: ["tests/support/global-setup.ts"],
    restoreMocks: true,
    // Code under test that reads env() needs the required auth secret; a fixed test-only value.
    env: { BETTER_AUTH_SECRET: "vitest-only-better-auth-secret-not-a-secret" },
  },
});
