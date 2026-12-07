/**
 * `pnpm demo:reset`: the nightly demo reset, run locally (release AC7). Retires the demo
 * organisation under `demo-hostels-retired-<YYYYMMDD>`, seeds a fresh one under the demo slug and
 * purges retired ones older than `DEMO_RETIRED_KEEP_DAYS`. A second run the same day does
 * nothing. The deployed app runs the same function from `POST /api/demo/reset`.
 *
 * Connects as the app (DATABASE_URL, app_rw: RLS applies) with the app's validated configuration.
 */
import { pool } from "../src/server/db/client.ts";
import { resetDemo } from "../src/server/demo/index.ts";
import { env } from "../src/server/env.ts";
import { DemoSeedError } from "../src/server/identity/demo.ts";
import { logger } from "../src/server/logger.ts";

let code = 0;
try {
  const result = await resetDemo({ keepDays: env().DEMO_RETIRED_KEEP_DAYS });
  if (!result.orgId) {
    console.log("Another reset is running; nothing done.");
  } else if (result.retiredOrgId) {
    console.log(`Retired ${result.retiredOrgId}; the demo is /o/${result.slug} again.`);
  } else {
    console.log(`The demo /o/${result.slug} was already reset today; nothing retired.`);
  }
  if (result.purgedOrgIds.length > 0) {
    console.log(`Purged ${result.purgedOrgIds.length} retired demo organisation(s).`);
  }
  logger().info({ reason: "demo.reset", ...result }, "demo reset");
} catch (error) {
  code = 1;
  console.error(
    error instanceof DemoSeedError ? error.message : `Reset failed: ${(error as Error).name}`,
  );
  if (!(error instanceof DemoSeedError)) {
    logger().error({ reason: "demo.reset_failed", error }, "demo reset failed");
  }
} finally {
  await pool().end();
}
process.exit(code);
