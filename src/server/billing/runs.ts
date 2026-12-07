import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { nextBillingDay, isBillingDay } from "@/lib/billing/periods";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { cycleRuns, subscriptions } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { loadProperty } from "../inventory/common";
import { enqueue } from "../jobs/queue";
import type { JobDeadHook, JobHandler } from "../jobs/registry";
import { effectiveStatus, isReadOnlyStatus } from "../subscriptions/status";
import {
  chunkSizeOf,
  clockOf,
  dateField,
  idField,
  loadRun,
  validation,
  type BillingDeps,
  type RunRecord,
} from "./common";
import { billChunk, loadPropertyContext, nextResidentIds, type PropertyContext } from "./engine";

/*
 * Cycle runs (spec "Cycle run", F7.1, F7.3). A person starts a run for a property and a period
 * start; the job `billing.cycle_run` bills one chunk of residents per transaction until done
 * and keeps the run's progress current. A run is one row per property and period; running it
 * again is a new pass that bills only what is still missing.
 */

export const CYCLE_RUN_JOB = "billing.cycle_run";

export const startCycleRunSchema = z.strictObject({
  propertyId: idField,
  periodStart: dateField("the period start"),
});

export const runIdSchema = z.strictObject({ runId: idField });

export interface StartedRun {
  runId: string;
  /** A run that was already queued or running is returned as it is. */
  existing: boolean;
  status: RunRecord["status"];
  pass: number;
  /** The job to kick after commit; null when the run was already finished. */
  jobId: string | null;
}

/**
 * The property of a run request: in scope (`NOT_FOUND`), not archived (`INVALID_TRANSITION`), a
 * billing-day date that is not later than the next period start after today in the property's
 * time zone, otherwise `VALIDATION_FAILED`. Past periods are allowed.
 */
export function checkRunPeriod(property: PropertyContext, periodStart: string, now: Date): void {
  if (property.status === "archived") {
    throw new AppError("INVALID_TRANSITION", "This property is archived. Runs can't be started.");
  }
  if (!isBillingDay(periodStart, property.billingDay)) {
    throw validation(
      "periodStart",
      `Pick a billing day: the ${property.billingDay}${ordinal(property.billingDay)} of a month.`,
    );
  }
  const today = propertyDate(now, property.timezone);
  const latest = nextBillingDay(today, property.billingDay);
  if (periodStart > latest) {
    throw validation("periodStart", "That period hasn't started yet. Pick an earlier date.");
  }
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10]!;
}

/**
 * `startCycleRun` (`billing.run`, AC6, AC7, AC10): creates the run of a property and period (one
 * per property and period start) and enqueues its job in the same transaction, audited
 * `cycle_run.started`. A run that is queued or running is returned as it is (`existing`). A
 * completed or failed run starts again as a new pass: counts reset, from the first resident,
 * billing only what is still missing (a resident who already holds the period's invoice is
 * skipped). The caller kicks the returned job after commit.
 */
export async function startCycleRun(
  ctx: AuthzCtx,
  rawInput: z.input<typeof startCycleRunSchema>,
  deps: BillingDeps = {},
): Promise<StartedRun> {
  const input = startCycleRunSchema.parse(rawInput);
  const clock = clockOf(deps);
  return withTenant(
    ctx,
    async (tx): Promise<StartedRun> => {
      await loadProperty(tx, ctx, "billing.run", input.propertyId, "share");
      const property = await loadPropertyContext(tx, ctx.orgId, input.propertyId);
      checkRunPeriod(property, input.periodStart, clock.now());

      await tx
        .insert(cycleRuns)
        .values({
          orgId: ctx.orgId,
          propertyId: property.id,
          periodStart: input.periodStart,
          startedBy: ctx.userId,
          startedRole: ctx.role,
        })
        .onConflictDoNothing();
      const [run] = await tx
        .select()
        .from(cycleRuns)
        .where(
          and(
            eq(cycleRuns.orgId, ctx.orgId),
            eq(cycleRuns.propertyId, property.id),
            eq(cycleRuns.periodStart, input.periodStart),
          ),
        )
        .for("update");
      if (!run) throw new Error("startCycleRun: run missing after insert");

      if (run.status === "queued" || run.status === "running") {
        // Created just now has a null job; an existing one is returned untouched.
        if (run.jobId !== null) {
          return {
            runId: run.id,
            existing: true,
            status: run.status,
            pass: run.pass,
            jobId: run.jobId,
          };
        }
      }
      const fresh = run.jobId === null;
      const pass = fresh ? run.pass : run.pass + 1;
      const jobId = await enqueue(tx, {
        orgId: ctx.orgId,
        type: CYCLE_RUN_JOB,
        payload: { runId: run.id, pass },
        dedupKey: `cycle:${run.id}:${pass}`,
        // The clock's "now", so a test's fake clock decides when the job is due.
        runAfter: clock.now(),
        maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
      });
      await tx
        .update(cycleRuns)
        .set({
          status: "queued",
          pass,
          cursorResidentId: null,
          residentsExamined: 0,
          invoicesIssued: 0,
          creditsIssued: 0,
          totalPaise: 0,
          lastError: null,
          finishedAt: null,
          startedBy: ctx.userId,
          startedRole: ctx.role,
          jobId,
        })
        .where(eq(cycleRuns.id, run.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "cycle_run.started",
        entity: { type: "cycle_run", id: run.id },
        propertyId: property.id,
        after: { periodStart: input.periodStart, pass },
      });
      return { runId: run.id, existing: false, status: "queued", pass, jobId };
    },
    deps.database ?? db(),
  );
}

export interface ContinuedRun {
  runId: string;
  status: RunRecord["status"];
  /** The job to kick, while the run is still working. */
  jobId: string | null;
}

/**
 * `continueCycleRun` (`billing.run`): what the run page's poll calls. Authorises the run and
 * says which job to kick after this call; it writes nothing. A finished run has nothing to kick.
 */
export async function continueCycleRun(
  ctx: AuthzCtx,
  rawInput: z.input<typeof runIdSchema>,
  deps: BillingDeps = {},
): Promise<ContinuedRun> {
  const input = runIdSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const run = await loadRun(tx, ctx, "billing.run", input.runId);
      const working = run.status === "queued" || run.status === "running";
      return { runId: run.id, status: run.status, jobId: working ? run.jobId : null };
    },
    deps.database ?? db(),
  );
}

/** Whether the organisation's subscription refuses writes right now (F17.3). */
async function organisationReadOnly(
  tx: Transaction,
  orgId: string,
  now: Date,
  graceDays: number,
): Promise<boolean> {
  const [row] = await tx
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId));
  return row ? isReadOnlyStatus(effectiveStatus(row, now, graceDays).status) : false;
}

/**
 * The job `billing.cycle_run`: one chunk of residents per call (so each chunk is its own
 * transaction and its progress is visible at once), `done: false` until the last chunk. It locks
 * the run, so overlapping runners take turns, and continues from the run's cursor, so a crashed
 * chunk (rolled back whole) is simply tried again. A run whose organisation has turned read-only
 * ends `failed` with `ORG_READ_ONLY`; starting it again after renewal runs a new pass.
 */
export const handleCycleRun: JobHandler = async (tx, job, context) => {
  const runId = String(job.payload.runId ?? "");
  const pass = Number(job.payload.pass ?? 0);
  const [run] = await tx
    .select()
    .from(cycleRuns)
    .where(and(eq(cycleRuns.id, runId), eq(cycleRuns.orgId, job.orgId)))
    .for("update");
  // A job of an older pass, or of a run that has ended: nothing to do.
  if (!run || run.pass !== pass || run.status === "completed" || run.status === "failed") {
    return { done: true };
  }
  const now = context.clock.now();
  const graceDays = context.services.limits?.GRACE_DAYS ?? env().GRACE_DAYS;
  if (await organisationReadOnly(tx, job.orgId, now, graceDays)) {
    await tx
      .update(cycleRuns)
      .set({ status: "failed", lastError: "ORG_READ_ONLY", finishedAt: now })
      .where(eq(cycleRuns.id, run.id));
    return { done: true };
  }

  const property = await loadPropertyContext(tx, job.orgId, run.propertyId);
  const limit = chunkSizeOf(context.services.limits);
  const ids = await nextResidentIds(tx, job.orgId, run.propertyId, run.cursorResidentId, limit);
  const result = await billChunk(
    tx,
    {
      property,
      periodStart: run.periodStart,
      actor: { userId: run.startedBy, role: run.startedRole },
      runId: run.id,
      jobId: job.id,
      now,
      jobMaxAttempts: context.services.limits?.JOB_MAX_ATTEMPTS,
    },
    ids,
  );
  const finished = ids.length < limit;
  await tx
    .update(cycleRuns)
    .set({
      status: finished ? "completed" : "running",
      cursorResidentId: ids.length > 0 ? ids[ids.length - 1]! : run.cursorResidentId,
      residentsExamined: sql`${cycleRuns.residentsExamined} + ${result.examined}`,
      invoicesIssued: sql`${cycleRuns.invoicesIssued} + ${result.invoices}`,
      creditsIssued: sql`${cycleRuns.creditsIssued} + ${result.credits}`,
      totalPaise: sql`${cycleRuns.totalPaise} + ${result.totalPaise}`,
      finishedAt: finished ? now : null,
    })
    .where(eq(cycleRuns.id, run.id));
  return { done: finished };
};

/**
 * When the job dies (attempts exhausted) the run turns `failed` with the error code, so the run
 * page offers "Resume" (a new pass). Runs in the job's own transaction.
 */
export const failRunOfDeadJob: JobDeadHook = async (tx, job, errorLabel) => {
  await tx
    .update(cycleRuns)
    .set({ status: "failed", lastError: errorLabel, finishedAt: new Date() })
    .where(
      and(
        eq(cycleRuns.id, String(job.payload.runId ?? "")),
        eq(cycleRuns.orgId, job.orgId),
        eq(cycleRuns.pass, Number(job.payload.pass ?? 0)),
        sql`${cycleRuns.status} in ('queued', 'running')`,
      ),
    );
};
