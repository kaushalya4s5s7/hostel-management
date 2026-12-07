/**
 * `pnpm jobs:run [--loop]`: runs due jobs once as the app (DATABASE_URL, app_rw: RLS applies)
 * with the app's validated configuration, the same call the scheduler makes through
 * POST /api/jobs/run (ADR-023). `--loop` repeats it every 5 seconds until Ctrl-C.
 */
import { pool } from "../src/server/db/client.ts";
import { env } from "../src/server/env.ts";
import { runJobs } from "../src/server/jobs/index.ts";

const loop = process.argv.slice(2).includes("--loop");
let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});

let code = 0;
try {
  do {
    const config = env();
    const { processed, remaining } = await runJobs({
      budgetMs: config.JOB_BATCH_SECONDS * 1000,
      limits: config,
    });
    console.log(`jobs: processed ${processed}, remaining ${remaining}`);
    if (loop && !stopping) await new Promise((resolve) => setTimeout(resolve, 5000));
  } while (loop && !stopping);
} catch (error) {
  code = 1;
  console.error(`Running jobs failed: ${(error as Error).name}`);
} finally {
  await pool().end();
}
process.exit(code);
