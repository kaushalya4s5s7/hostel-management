/**
 * `pnpm db:seed-demo`: creates the demo organisation "Demo Hostels" and its six accounts, or puts
 * them back as seeded (idempotent; spec identity-and-access AC18, ADR-017), then every feature's
 * demo data (`seedDemoAll`, the same sequence the nightly reset runs).
 *
 * Connects as the app (DATABASE_URL, app_rw: RLS applies) and reads the app's validated
 * configuration (src/server/env.ts). Prints the organisation and the account emails; the
 * passwords are random and never printed: demo accounts are opened with the sign-in page's
 * "Try the demo as …" buttons when DEMO_MODE=true.
 */
import { db, pool } from "../src/server/db/client.ts";
import { seedDemoAll, withDemoLock } from "../src/server/demo/index.ts";
import { DemoSeedError } from "../src/server/identity/demo.ts";
import { logger } from "../src/server/logger.ts";

let code = 0;
try {
  // The demo lock: a deploy's seed and a nightly reset never run the same steps at once.
  const result = await withDemoLock(pool(), () => seedDemoAll(db()), { wait: true });
  if (!result) throw new DemoSeedError("A demo reset is still running; try again in a minute.");
  console.log(
    `${result.organizationCreated ? "Created" : "Restored"} the demo organisation /o/${result.slug}`,
  );
  for (const account of result.accounts) {
    console.log(`  ${account.role.padEnd(12)} ${account.email}${account.created ? " (new)" : ""}`);
  }
  for (const line of result.lines) console.log(`  ${line}`);
  logger().info({ reason: "demo.seeded", orgId: result.orgId }, "demo organisation seeded");
} catch (error) {
  code = 1;
  console.error(
    error instanceof DemoSeedError ? error.message : `Seeding failed: ${(error as Error).name}`,
  );
  if (!(error instanceof DemoSeedError)) {
    logger().error({ reason: "demo.seed_failed", error }, "demo seed failed");
  }
} finally {
  await pool().end();
}
process.exit(code);
