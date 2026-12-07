import "server-only";
import { sql } from "drizzle-orm";
import { systemClock, type Clock } from "../adapters/clock";
import { db, type Database } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { logger, type Logger } from "../logger";
import { ensureDailyJobs } from "./daily";
import "./handlers";
import type { JobPayload } from "./queue";
import {
  deadHookFor,
  handlerFor,
  registeredTypes,
  type JobRecord,
  type JobServices,
} from "./registry";

export interface RunOptions {
  /** Work for at most this long (wall clock); a job in progress may finish its chunk. */
  budgetMs: number;
  /** Run only these jobs (a kick). */
  only?: readonly string[];
  /** Visit only this organisation (a kick knows it). */
  orgId?: string;
  clock?: Clock;
  database?: Database;
  limits?: { JOB_BATCH_SECONDS?: number; JOB_KICK_SECONDS?: number };
  services?: JobServices;
  /**
   * Make today's job of every daily type first (ADR-026). Default: yes for the scheduler's call,
   * no when the call names jobs (`only`, a kick).
   */
  ensureDaily?: boolean;
  /** Where outcomes are logged; default: the process logger (nothing if unconfigured). */
  log?: Pick<Logger, "info" | "warn" | "error">;
}

export interface RunResult {
  processed: number;
  remaining: number;
}

/** Where the walk over organisations starts, so a busy first organisation can't starve others. */
let rotation = 0;

/** Seconds a claimed job stays leased: twice the batch, so a slow runner isn't taken over. */
function leaseSeconds(options: RunOptions): number {
  return 2 * (options.limits?.JOB_BATCH_SECONDS ?? env().JOB_BATCH_SECONDS);
}

interface Claimed extends JobRecord {
  maxAttempts: number;
}

/** The first due job (queued, or running with an expired lease), leased to this runner. */
async function claim(
  tx: Transaction,
  orgId: string,
  now: Date,
  leaseUntil: Date,
  only: readonly string[] | undefined,
): Promise<Claimed | null> {
  const restrict = only ? sql`and ${inList(sql`id::text`, only)}` : sql``;
  const types = registeredTypes();
  const { rows } = await tx.execute<{
    id: string;
    type: string;
    payload: JobPayload;
    attempts: number;
    max_attempts: number;
  }>(sql`
    update jobs set status = 'running', locked_until = ${leaseUntil.toISOString()}
     where id = (
       select id from jobs
        where org_id = ${orgId}
          and ${inList(sql`type`, types)}
          and run_after <= ${now.toISOString()}
          and (status = 'queued' or (status = 'running' and locked_until < ${now.toISOString()}))
          ${restrict}
        order by run_after, created_at, id
        for update skip locked
        limit 1)
    returning id, type, payload, attempts, max_attempts`);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    orgId,
    type: row.type,
    payload: row.payload,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

/** The error code or class name, never a message: a message can quote a person's data. */
function errorLabel(error: unknown): string {
  if (error instanceof AppError) return error.code;
  if (error instanceof Error) return error.name.slice(0, 80);
  return typeof error;
}

function backoffMinutes(attempts: number): number {
  return Math.min(2 ** attempts, 60);
}

async function logOutcome(
  options: RunOptions,
  level: "info" | "warn" | "error",
  fields: Record<string, unknown>,
  message: string,
): Promise<void> {
  try {
    (options.log ?? logger())[level](fields, message);
  } catch {
    // Logging must not undo a job's outcome (and the logger needs the app's configuration).
  }
}

/** Records the failure of an attempt in its own transaction (the handler's rolled back). */
async function recordFailure(
  options: RunOptions,
  database: Database,
  job: Claimed,
  error: unknown,
  now: Date,
): Promise<void> {
  const attempts = job.attempts + 1;
  const dead = attempts >= job.maxAttempts;
  const label = errorLabel(error);
  const retryAt = new Date(now.getTime() + backoffMinutes(attempts) * 60_000);
  await withTenant(
    { orgId: job.orgId },
    async (tx) => {
      await tx.execute(sql`
        update jobs
           set status = ${dead ? "dead" : "queued"}, attempts = ${attempts}, last_error = ${label},
               locked_until = null,
               run_after = ${dead ? now.toISOString() : retryAt.toISOString()},
               finished_at = ${dead ? now.toISOString() : null}
         where id = ${job.id}`);
      // The feature's own record of the failure (a cycle run turns `failed`), in the same
      // transaction as the job's death.
      if (dead) await deadHookFor(job.type)?.(tx, { ...job, attempts }, label);
    },
    database,
  );
  await logOutcome(
    options,
    dead ? "error" : "warn",
    {
      reason: dead ? "job.dead" : "job.retry",
      type: job.type,
      jobId: job.id,
      orgId: job.orgId,
      attempts,
      errorCode: label,
    },
    dead ? "job is dead" : "job failed, will retry",
  );
}

/**
 * Runs due jobs within a time budget (ADR-023). It walks the organisations from the global
 * `organizations` table, starting at a rotating place; in each, one transaction claims a job
 * (`FOR UPDATE SKIP LOCKED`, leased for `2 × JOB_BATCH_SECONDS`) and a second runs its handler
 * and records the outcome with it, so a handler's writes and its `succeeded` commit together.
 * A failure rolls the handler back and is recorded afterwards: queued again with backoff
 * `min(2^attempts, 60)` minutes, `dead` after `max_attempts`. `last_error` is the error code or
 * class name only. A job whose type has no handler in this process (a newer deploy's) is left
 * queued, not failed.
 */
export async function runJobs(options: RunOptions): Promise<RunResult> {
  const database = options.database ?? db();
  const clock = options.clock ?? systemClock;
  const deadline = Date.now() + options.budgetMs;
  const lease = leaseSeconds(options);
  const services = options.services ?? {};
  const ensureDaily = options.ensureDaily ?? !options.only;

  const { rows: orgRows } = await database.execute<{ id: string }>(
    options.orgId
      ? sql`select id from organizations where id = ${options.orgId}`
      : sql`select id from organizations order by id`,
  );
  const orgIds = orgRows.map((row) => row.id);
  if (orgIds.length > 1) {
    const start = rotation++ % orgIds.length;
    orgIds.push(...orgIds.splice(0, start));
  }

  let processed = 0;
  const visited: string[] = [];
  for (const orgId of orgIds) {
    if (Date.now() >= deadline) break;
    visited.push(orgId);
    let first = true;
    while (Date.now() < deadline) {
      const now = clock.now();
      const makeDaily = ensureDaily && first;
      first = false;
      const job = await withTenant(
        { orgId },
        async (tx) => {
          if (makeDaily) await ensureDailyJobs(tx, orgId, now, services.limits);
          return claim(tx, orgId, now, new Date(now.getTime() + lease * 1000), options.only);
        },
        database,
      );
      if (!job) break;
      processed += 1;
      const handler = handlerFor(job.type);
      try {
        if (!handler) throw new AppError("INTERNAL", "no handler registered for the job type");
        await withTenant(
          { orgId },
          async (tx) => {
            const { done, runAfter } = await handler(tx, job, { clock, deadline, services });
            const at = clock.now().toISOString();
            // A chunked job goes back to the queue at once, without counting an attempt; a
            // deferred one waits for the time it names.
            await tx.execute(
              done
                ? sql`update jobs set status = 'succeeded', locked_until = null, finished_at = ${at}, last_error = null where id = ${job.id}`
                : sql`update jobs set status = 'queued', locked_until = null, run_after = ${(runAfter ?? clock.now()).toISOString()} where id = ${job.id}`,
            );
          },
          database,
        );
        await logOutcome(
          options,
          "info",
          { reason: "job.ran", type: job.type, jobId: job.id, orgId, attempts: job.attempts },
          "job ran",
        );
      } catch (error) {
        try {
          await recordFailure(options, database, job, error, clock.now());
        } catch (recordError) {
          // The job keeps its lease and is claimed again when it expires.
          await logOutcome(
            options,
            "error",
            {
              reason: "job.record_failed",
              type: job.type,
              jobId: job.id,
              orgId,
              errorCode: errorLabel(recordError),
            },
            "could not record a job failure",
          );
        }
      }
    }
  }

  let remaining = 0;
  const now = clock.now().toISOString();
  for (const orgId of visited) {
    const restrict = options.only ? sql`and ${inList(sql`id::text`, options.only)}` : sql``;
    const count = await withTenant(
      { orgId },
      async (tx) => {
        const { rows } = await tx.execute<{ n: string }>(sql`
          select count(*)::text as n from jobs
           where org_id = ${orgId} and ${inList(sql`type`, registeredTypes())}
             and run_after <= ${now}
             and (status = 'queued' or (status = 'running' and locked_until < ${now}))
             ${restrict}`);
        return Number(rows[0]?.n ?? 0);
      },
      database,
    );
    remaining += count;
  }
  return { processed, remaining };
}
