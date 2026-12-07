import "server-only";
import { env } from "../env";
import type { Transaction } from "../db/tenant";
import { enqueue } from "./queue";
import { dailyTypes, type JobLimits } from "./registry";

/**
 * Daily jobs (ADR-026): for each registered daily type, once the UTC hour has passed, inserts
 * that type's job for today's UTC date in the organisation of `tx` (dedup key `<type>:<date>`,
 * `run_after` that date at the hour, payload `{date}`). A second call the same day, or a second
 * runner, changes nothing. Days the runner never ran get no job: the handler owns catch-up.
 * Configuration the process doesn't have (a test without limits or env) skips the type.
 */
export async function ensureDailyJobs(
  tx: Transaction,
  orgId: string,
  now: Date,
  limits: JobLimits = {},
): Promise<void> {
  const date = now.toISOString().slice(0, 10);
  for (const { type, schedule } of dailyTypes()) {
    let hourUtc: number;
    let maxAttempts: number;
    try {
      hourUtc = typeof schedule.hourUtc === "number" ? schedule.hourUtc : schedule.hourUtc(limits);
      maxAttempts = limits.JOB_MAX_ATTEMPTS ?? env().JOB_MAX_ATTEMPTS;
    } catch {
      continue;
    }
    if (now.getUTCHours() < hourUtc) continue;
    const runAfter = new Date(`${date}T${String(hourUtc).padStart(2, "0")}:00:00Z`);
    await enqueue(tx, {
      orgId,
      type,
      payload: { date },
      dedupKey: `${type}:${date}`,
      runAfter,
      maxAttempts,
    });
  }
}
