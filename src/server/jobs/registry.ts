import "server-only";
import type { Clock } from "../adapters/clock";
import type { Transaction } from "../db/tenant";
import type { FileStorage } from "../files";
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
  DUES_REMINDER_OFFSETS?: readonly number[];
  DUES_REMINDER_HOUR_UTC?: number;
  DUES_REMINDER_CATCH_UP_DAYS?: number;
  DUES_REMINDER_CHUNK?: number;
  ANNOUNCEMENT_MAX_RECIPIENTS?: number;
  // bulk-import
  IMPORT_CHUNK_ROWS?: number;
  IMPORT_MAX_ROWS?: number;
}

export interface JobServices {
  limits?: JobLimits;
  /** Mail delivery (default `sendMail`). */
  deliver?: (message: MailMessage) => Promise<boolean>;
  /** Mail delivery that reports the outcome (default `deliverMail`): the delivery log's mail. */
  deliverMail?: (message: MailMessage) => Promise<MailResult>;
  /** The public origin used in links (default `BETTER_AUTH_URL`). */
  baseUrl?: string;
  /** File storage (report exports, bulk-import uploads); default the configured backend. */
  storage?: FileStorage;
  /** Report export limits (default the env module). */
  exportLimits?: { EXPORT_MAX_ROWS?: number; EXPORT_PDF_MAX_ROWS?: number };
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

/**
 * A daily job type (ADR-026): the runner makes one job per organisation per UTC day once the
 * hour has passed. The hour is a number, or read from the limits when the runner makes the job
 * (so registering a type needs no configuration).
 */
export interface DailySchedule {
  hourUtc: number | ((limits: JobLimits) => number);
}

interface Registration {
  handler: JobHandler;
  onDead?: JobDeadHook;
  daily?: DailySchedule;
}
const handlers = new Map<string, Registration>();

/** Registers the handler of a job type (a later registration of the same type replaces it). */
export function registerJob(
  type: string,
  handler: JobHandler,
  options: { onDead?: JobDeadHook; daily?: DailySchedule } = {},
): void {
  handlers.set(type, { handler, onDead: options.onDead, daily: options.daily });
}

/** The registered daily types and their schedules. */
export function dailyTypes(): { type: string; schedule: DailySchedule }[] {
  return [...handlers.entries()].flatMap(([type, registration]) =>
    registration.daily ? [{ type, schedule: registration.daily }] : [],
  );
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
