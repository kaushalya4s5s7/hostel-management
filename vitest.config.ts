import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Test files that move `Date` forward (vi.setSystemTime) while making Better Auth requests.
 * The library prunes its shared `rate_limit` table by "now − window", so a file living days
 * ahead deletes every other file's fresh counters (retro R50). Each runs alone, after the
 * rest. `tests/harness/vitest-config.test.ts` fails if a file fakes the clock without being here.
 */
export const CLOCK_FILES = ["tests/db/sign-in.test.ts", "tests/db/sign-up.test.ts"];

const shared = {
  environment: "node" as const,
  globalSetup: ["tests/support/global-setup.ts"],
  restoreMocks: true,
  // Code under test that reads env() needs the required auth secret; a fixed test-only value.
  env: { BETTER_AUTH_SECRET: "vitest-only-better-auth-secret-not-a-secret" },
};

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      "server-only": fileURLToPath(new URL("./tests/support/server-only.ts", import.meta.url)),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          ...shared,
          name: "default",
          include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
          exclude: ["node_modules/**", "e2e/**", ".next/**", ...CLOCK_FILES],
          sequence: { groupOrder: 0 },
        },
      },
      ...CLOCK_FILES.map((file, index) => ({
        extends: true as const,
        test: {
          ...shared,
          name: `clock-${index + 1}`,
          include: [file],
          sequence: { groupOrder: index + 1 },
        },
      })),
    ],
  },
});
