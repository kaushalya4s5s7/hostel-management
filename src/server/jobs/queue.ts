import "server-only";
import { and, eq } from "drizzle-orm";
import { jobs } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { env } from "../env";

/**
 * A job's payload: ids and plain values only, never names, addresses or amounts a person could
 * read (ADR-023). Handlers load what they need inside the tenant.
 */
export type JobPayload = Record<string, string | number | boolean | null>;

export interface NewJob {
  orgId: string;
  /** `<feature>.<name>`, e.g. `maintenance.emergency_mail`. */
  type: string;
  payload?: JobPayload;
  /** A second enqueue with the same key in the organisation returns the first job. */
  dedupKey?: string;
  /** Not run before this instant (default: now). */
  runAfter?: Date;
  /** Defaults to `JOB_MAX_ATTEMPTS`. */
  maxAttempts?: number;
}

/**
 * Writes a job in the caller's `withTenant` transaction: it commits or rolls back with the
 * business change (the outbox, invariant 9). On a dedup conflict nothing is written and the id
 * of the first job is returned. Returns the job id.
 */
export async function enqueue(tx: Transaction, job: NewJob): Promise<string> {
  const [row] = await tx
    .insert(jobs)
    .values({
      orgId: job.orgId,
      type: job.type,
      payload: job.payload ?? {},
      dedupKey: job.dedupKey ?? null,
      maxAttempts: job.maxAttempts ?? env().JOB_MAX_ATTEMPTS,
      ...(job.runAfter ? { runAfter: job.runAfter } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  if (row) return row.id;
  // Only the (org, dedup_key) index can conflict: the first job is still there.
  const [first] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.orgId, job.orgId), eq(jobs.dedupKey, job.dedupKey ?? "")));
  if (!first) throw new Error("enqueue: conflict without a first job");
  return first.id;
}
