import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Test files that move `Date` forward (vi.setSystemTime) while making Better Auth requests.
 * The library prunes its shared `rate_limit` table by "now − window", so a file living days
 * ahead deletes every other file's fresh counters (retro R50). Each runs alone, after the
 * rest. `tests/harness/vitest-config.test.ts` fails if a file fakes the clock without being here.
 */
export const CLOCK_FILES = ["tests/db/sign-in.test.ts", "tests/db/sign-up.test.ts"];

/**
 * Test files that assert a wall-clock budget (the 1,000-bed board under 300 ms). Beside the
 * other files they measure the machine's load, not the query: on a two-core CI runner the same
 * read took 430 ms. Each runs alone, after everything else; the budget itself is unchanged.
 */
export const TIMING_FILES = ["tests/db/board.test.ts"];

const shared = {
  environment: "node" as const,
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
    // Once per run, at the root: per project it would reset the database again mid-run while
    // another project's files use it (R53).
    globalSetup: ["tests/support/global-setup.ts"],
    // Parallel builders share one Docker Postgres (8 GB VM, max_connections 100): each sets
    // VITEST_MAX_WORKERS=2 so three full runs at once can't exhaust it (retro: wave 3 freeze).
    ...(process.env.VITEST_MAX_WORKERS
      ? { maxWorkers: Number(process.env.VITEST_MAX_WORKERS) }
      : {}),
    projects: [
      {
        extends: true,
        test: {
          ...shared,
          name: "default",
          include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
          exclude: ["node_modules/**", "e2e/**", ".next/**", ...CLOCK_FILES, ...TIMING_FILES],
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
      ...TIMING_FILES.map((file, index) => ({
        extends: true as const,
        test: {
          ...shared,
          name: `timing-${index + 1}`,
          include: [file],
          sequence: { groupOrder: CLOCK_FILES.length + index + 1 },
        },
      })),
    ],
  },
});
