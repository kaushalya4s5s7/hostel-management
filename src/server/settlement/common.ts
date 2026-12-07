import "server-only";
import { z } from "zod";
import type { Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { env } from "../env";
import { AppError } from "../errors";
import type { FileStorage } from "../files";

/**
 * What the checkout services need besides the request context; `database`, `clock` and
 * `limits` are for tests (the app reads the env module and the system clock).
 */
export interface SettlementDeps {
  database?: Database;
  /** The only source of "now": the notice's timestamp and "today" in the property's zone. */
  clock?: Clock;
  limits?: {
    PAGE_SIZE?: number;
    MAX_PAGE_SIZE?: number;
    MAX_UPLOAD_BYTES?: number;
    APPROVAL_THRESHOLD_PAISE?: number;
  };
  /** File storage (evidence); tests pass the local backend. */
  storage?: FileStorage;
}

export const NOT_FOUND_MESSAGE = "We couldn't find that.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from a form or URL: checked to be a uuid before it reaches a query. */
export const idField = z.string().max(64);

/** A calendar date as a form sends it (`2027-01-10`), checked to be a real one. */
export const dateField = (label: string) =>
  z
    .string({ error: `Enter ${label}.` })
    .regex(/^\d{4}-\d{2}-\d{2}$/, `Enter ${label} as a date.`)
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
    }, `Enter ${label} as a date.`);

/** The key a retryable write carries (ADR-008): any client-generated string. */
export const idempotencyKeyField = z
  .string({ error: "Reload the page and try again." })
  .trim()
  .min(8, "Reload the page and try again.")
  .max(100, "Reload the page and try again.");

export const REASON_MAX = 500;

export function notFound(): AppError {
  return new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
}

export function forbidden(): AppError {
  return new AppError("FORBIDDEN", "Your role doesn't allow this.");
}

export function validation(field: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

/** The unique constraint a database error violated (SQLSTATE 23505), or null. */
export function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  return cause?.code === "23505" ? (cause.constraint ?? "") : null;
}

export function pageSizeOf(deps: SettlementDeps): number {
  const page = deps.limits?.PAGE_SIZE ?? env().PAGE_SIZE;
  const max = deps.limits?.MAX_PAGE_SIZE ?? env().MAX_PAGE_SIZE;
  return Math.min(page, max);
}

/** `date` plus whole days, as `YYYY-MM-DD` (calendar arithmetic, no time zone involved). */
export function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}
