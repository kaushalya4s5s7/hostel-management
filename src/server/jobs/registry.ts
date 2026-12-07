import "server-only";
import type { Clock } from "../adapters/clock";
import type { Transaction } from "../db/tenant";
import type { MailMessage } from "../mail";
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

export interface JobServices {
  /** Mail delivery (default `sendMail`). */
  deliver?: (message: MailMessage) => Promise<boolean>;
  /** The public origin used in links (default `BETTER_AUTH_URL`). */
  baseUrl?: string;
}

/**
 * Runs inside the job's own `withTenant` transaction. `done: false` says "more to do": the job
 * is queued again at once without counting an attempt (a chunked job). A throw rolls the
 * transaction back and counts an attempt. Handlers must be idempotent: delivery is at least
 * once (ADR-B5).
 */
export type JobHandler = (
  tx: Transaction,
  job: JobRecord,
  context: JobContext,
) => Promise<{ done: boolean }>;

const handlers = new Map<string, JobHandler>();

/** Registers the handler of a job type (a later registration of the same type replaces it). */
export function registerJob(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

export function handlerFor(type: string): JobHandler | undefined {
  return handlers.get(type);
}

/** The types this process can run: a job of another type (a newer deploy's) is left queued. */
export function registeredTypes(): string[] {
  return [...handlers.keys()];
}
