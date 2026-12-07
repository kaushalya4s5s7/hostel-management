import "server-only";
import { env } from "../env";
import { runJobs, type RunOptions, type RunResult } from "./runner";

/** What features use from the job module (ADR-023, ARCHITECTURE.md). */
export { enqueue, type JobPayload, type NewJob } from "./queue";
export {
  registerJob,
  type JobContext,
  type JobDeadHook,
  type JobLimits,
  type JobHandler,
  type JobRecord,
  type JobServices,
} from "./registry";
export { runJobs, type RunOptions, type RunResult } from "./runner";

/**
 * The in-request kick: after a commit that enqueued work, run those jobs for at most
 * `JOB_KICK_SECONDS`. Never throws: correctness never depends on the kick, because a job left
 * over is finished by the next kick or runner call.
 */
export async function kickJobs(
  orgId: string,
  jobIds: readonly string[],
  options: Partial<Omit<RunOptions, "only" | "orgId">> = {},
): Promise<RunResult | null> {
  if (jobIds.length === 0) return null;
  try {
    const kickSeconds = options.limits?.JOB_KICK_SECONDS ?? env().JOB_KICK_SECONDS;
    // A kick never makes the daily jobs: that is the scheduler's call (ADR-026).
    return await runJobs({
      budgetMs: kickSeconds * 1000,
      ...options,
      ensureDaily: false,
      only: jobIds,
      orgId,
    });
  } catch {
    return null;
  }
}
