import "server-only";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { env } from "../env";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import type { MailMessage, MailResult } from "../mail";

/**
 * What the communications services need besides the request context; `database`, `clock` and
 * `limits` are for tests (the app reads the env module and the system clock).
 */
export interface CommunicationsDeps {
  database?: Database;
  clock?: Clock;
  limits?: {
    PAGE_SIZE?: number;
    MAX_PAGE_SIZE?: number;
    ANNOUNCEMENT_MAX_RECIPIENTS?: number;
    ANNOUNCEMENTS_PER_DAY?: number;
    ANNOUNCEMENT_EMAIL_BATCH?: number;
    MAIL_MAX_PER_SECOND?: number;
    MAIL_MAX_ATTEMPTS?: number;
    BETTER_AUTH_URL?: string;
    // part 2
    JOB_MAX_ATTEMPTS?: number;
    DUES_REMINDER_OFFSETS?: readonly number[];
    ANNOUNCEMENT_SCHEDULE_MAX_DAYS?: number;
  };
  /** Email delivery (ticket 02); tests pass a fake, the app uses the configured mailer. */
  deliver?: (message: MailMessage) => Promise<MailResult>;
}

export const NOT_FOUND_MESSAGE = "We couldn't find that.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from a form or URL: checked to be a uuid before it reaches a query. */
export const idField = z.string().max(64);

/** A client-made key for a retryable write (ADR-008): a UUID. */
export const idempotencyKeyField = z.uuid({ error: "Reload the page and try again." });

export function notFound(): AppError {
  return new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
}

export function clockOf(deps: CommunicationsDeps): Clock {
  return deps.clock ?? { now: () => new Date() };
}

export function pageSizeOf(deps: CommunicationsDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

/**
 * Inbox and preferences are "self" (spec Permissions): any member uses their own, so no
 * permission is checked. A support operator under a grant has no membership and so no inbox.
 */
export function requireSelf(ctx: Pick<AuthzCtx, "support" | "portalAccess">): void {
  // A resident whose portal access has ended sees nothing of the organisation (ADR-029).
  if (ctx.portalAccess === "ended") throw notFound();
  if (ctx.support) {
    throw new AppError("FORBIDDEN", "Support access is read-only and limited to viewing.");
  }
}

/** The scope of a membership as SQL: announcements whose properties are all inside it. */
export type Scope = AuthzCtx["propertyScope"];

/** The job type that sends queued deliveries of an organisation (`dispatch.ts`, part 2). */
export const EMAIL_DISPATCH_JOB = "communications.email_dispatch";

/**
 * Attempts a job this module enqueues may take (`JOB_MAX_ATTEMPTS`): the given limits, else the
 * env module.
 */
export function jobMaxAttempts(deps: CommunicationsDeps): number {
  return deps.limits?.JOB_MAX_ATTEMPTS ?? env().JOB_MAX_ATTEMPTS;
}
