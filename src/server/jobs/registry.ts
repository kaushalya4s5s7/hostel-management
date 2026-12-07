import "server-only";
import type { Clock } from "../adapters/clock";
import type { Transaction } from "../db/tenant";
import type { MailMessage, MailResult } from "../mail";
import type { JobPayload } from "./queue";

/** The job row a handler is given. */
export interface JobRecord {
  id: string;
  orgId: string;
  type: string;
  payload: JobPayload;
  attempts: number;
}

/** What the runner passes to every handler besides the transaction. */
export interface JobContext {
  clock: Clock;
  /** Wall-clock deadline (ms since the epoch) of this runner call: a chunked job stops by it. */
  deadline: number;
  /** For tests: collaborators a handler would otherwise take from the app's configuration. */
  services: JobServices;
}

/** Limits a handler reads (the app passes none and the env module answers; tests pass them). */
export interface JobLimits {
  BILLING_CHUNK_SIZE?: number;
  GRACE_DAYS?: number;
  APPROVAL_THRESHOLD_PAISE?: number;
  PAGE_SIZE?: number;
  MAX_PAGE_SIZE?: number;
  JOB_MAX_ATTEMPTS?: number;
  JOB_BATCH_SECONDS?: number;
  JOB_KICK_SECONDS?: number;
  // communications part 2
  MAIL_DISPATCH_BATCH?: number;
  MAIL_MAX_PER_SECOND?: number;
  MAIL_MAX_ATTEMPTS?: number;
}

export interface JobServices {
  limits?: JobLimits;
  /** Mail delivery (default `sendMail`). */
  deliver?: (message: MailMessage) => Promise<boolean>;
  /** Mail delivery that reports the outcome (default `deliverMail`): the delivery log's mail. */
  deliverMail?: (message: MailMessage) => Promise<MailResult>;
  /** The public origin used in links (default `BETTER_AUTH_URL`). */
  baseUrl?: string;
}

/**
 * Runs inside the job's own `withTenant` transaction. `done: false` says "more to do": the job
 * is queued again at once without counting an attempt (a chunked job), or not before `runAfter`
 * when it gives one (deferred work). A throw rolls the
 * transaction back and counts an attempt. Handlers must be idempotent: delivery is at least
 * once (ADR-023).
 */
export type JobHandler = (
  tx: Transaction,
  job: JobRecord,
  context: JobContext,
) => Promise<{ done: boolean; runAfter?: Date }>;

/**
 * Runs in its own tenant transaction when a job of the type ends `dead` (attempts exhausted),
 * so the feature can record the failure in its own rows (a cycle run turns `failed`).
 */
export type JobDeadHook = (tx: Transaction, job: JobRecord, errorLabel: string) => Promise<void>;

interface Registration {
  handler: JobHandler;
  onDead?: JobDeadHook;
}
const handlers = new Map<string, Registration>();

/** Registers the handler of a job type (a later registration of the same type replaces it). */
export function registerJob(
  type: string,
  handler: JobHandler,
  options: { onDead?: JobDeadHook } = {},
): void {
  handlers.set(type, { handler, onDead: options.onDead });
}

export function handlerFor(type: string): JobHandler | undefined {
  return handlers.get(type)?.handler;
}

export function deadHookFor(type: string): JobDeadHook | undefined {
  return handlers.get(type)?.onDead;
}

/** The types this process can run: a job of another type (a newer deploy's) is left queued. */
export function registeredTypes(): string[] {
  return [...handlers.keys()];
}
