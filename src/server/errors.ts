import "server-only";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { requestLogger } from "./logger";

/**
 * Stable error codes and their HTTP status (doc 03 §3.6). Features add their specific conflict
 * codes (`BED_UNAVAILABLE`, …: 409) and `PLAN_LIMIT_*` codes (403) here.
 */
const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  ORG_READ_ONLY: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  // identity-and-access (doc 03 §3.3)
  EMAIL_TAKEN: 409,
  WEAK_PASSWORD: 400,
  RATE_LIMITED: 429,
  ALREADY_MEMBER: 409,
  ROLE_NOT_ASSIGNABLE: 403,
  INVITE_INVALID: 404,
  INVITE_EXPIRED: 409,
  INVITE_USED: 409,
  INVITE_EMAIL_MISMATCH: 403,
  // Owner/admin without TOTP (set it up first), or turning TOTP off while the role requires it.
  MFA_REQUIRED: 403,
  LAST_OWNER: 409,
  // properties-and-inventory (doc 03 §3.3)
  CODE_TAKEN: 409,
  NAME_TAKEN: 409,
  ROOM_NUMBER_TAKEN: 409,
  BED_CODE_TAKEN: 409,
  RATE_DATE_TAKEN: 409,
  HAS_ACTIVE_STAYS: 409,
  BED_OCCUPIED: 409,
  INVALID_TRANSITION: 409,
  // subscriptions-and-support (doc 03 §3.3, §3.6)
  PLAN_LIMIT_PROPERTIES: 403,
  PLAN_LIMIT_BEDS: 403,
  PLAN_BELOW_USAGE: 409,
  // --- track A (residents) ---
  POSSIBLE_DUPLICATE: 409,
  NO_CONTACT: 409,
  FILE_TYPE_NOT_ALLOWED: 400,
  FILE_TOO_LARGE: 400,
  UPLOAD_MISSING: 409,
  UPLOAD_MISMATCH: 422,
  // --- end track A ---
  // feature 4 (allocation)
  BED_NOT_SELLABLE: 409,
  BED_UNAVAILABLE: 409,
  RESIDENT_HAS_HOLD: 409,
  RESIDENT_HAS_STAY: 409,
  ALREADY_CHECKED_IN: 409,
  BACKDATE_NOT_ALLOWED: 403,
  EFFECTIVE_DATE_INVALID: 409,
  // --- end feature 4 (allocation) ---
  // feature 8 (maintenance)
  ASSIGNEE_NOT_ELIGIBLE: 409,
  RESIDENT_NO_PROPERTY: 409,
  TOO_MANY_PHOTOS: 409,
  // billing
  ADJUSTMENT_EXCEEDS_TOTAL: 409,
  HAS_ADJUSTMENTS: 409,
  HAS_PAYMENTS: 409,
  SELF_APPROVAL_NOT_ALLOWED: 403,
  // communications
  AUDIENCE_EMPTY: 409,
  AUDIENCE_TOO_LARGE: 409,
  CANNOT_DISABLE_ESSENTIAL: 409,
  // subscriptions part 2: an organisation export above ORG_EXPORT_MAX_ROWS
  TOO_MANY_ROWS: 409,
  // payments-and-ledger
  NOTHING_DUE: 409,
  PROVIDER_UNAVAILABLE: 503,
  ALREADY_REVERSED: 409,
  ALREADY_MATCHED: 409,
  SETTLEMENT_AMOUNT_MISMATCH: 409,
  TOO_MANY_CLAIMS: 409,
  // checkout-and-settlement
  NOTICE_EXISTS: 409,
  NOTICE_REQUIRED: 409,
  EXIT_NOT_CONFIRMED: 409,
  DEDUCTIONS_EXCEED_DEPOSIT: 409,
  SETTLEMENT_CHANGED: 409,
  REFUND_EXCEEDS_BALANCE: 409,
  ALREADY_REFUNDED: 409,
  NOT_APPROVED: 409,
  TOO_MANY_FILES: 409,
  // bulk-import
  BATCH_NOT_VALIDATED: 409,
  TOTALS_MISMATCH: 409,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;
export type FieldErrors = Record<string, string[]>;

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; message: string; fieldErrors?: FieldErrors } };

/** What the user sees for anything unexpected; the detail goes only to the log. */
export const GENERIC_MESSAGE = "Something went wrong. Please try again.";
const VALIDATION_MESSAGE = "Some fields need attention.";

export function statusOf(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

/** An expected failure with a user-facing, plain-language message (PRD §11). */
export class AppError extends Error {
  override name = "AppError";
  // Plain fields, not parameter properties: the command-line scripts run this file with Node's
  // type stripping, which accepts only erasable syntax (scripts/ts-paths.mjs).
  readonly code: ErrorCode;
  readonly fieldErrors?: FieldErrors;
  constructor(code: ErrorCode, message: string, fieldErrors?: FieldErrors) {
    super(message);
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

type Failure = Extract<Result<never>, { ok: false }>["error"];

/** Classify any thrown value. Next.js control flow (redirect, notFound) is rethrown untouched. */
async function toFailure(error: unknown, where: string): Promise<Failure> {
  unstable_rethrow(error);
  if (error instanceof AppError) {
    return error.fieldErrors
      ? { code: error.code, message: error.message, fieldErrors: error.fieldErrors }
      : { code: error.code, message: error.message };
  }
  if (error instanceof z.ZodError) {
    return {
      code: "VALIDATION_FAILED",
      message: VALIDATION_MESSAGE,
      fieldErrors: fieldErrorsOf(error),
    };
  }
  const log = await requestLogger();
  log.error({ err: error, reason: "INTERNAL" }, `unexpected error in ${where}`);
  return { code: "INTERNAL", message: GENERIC_MESSAGE };
}

/** Field errors keyed by path; errors on the whole input go under `_form`. */
function fieldErrorsOf(error: z.ZodError): FieldErrors {
  const { formErrors, fieldErrors } = z.flattenError(error);
  const result: FieldErrors = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    if (Array.isArray(messages) && messages.length > 0) result[key] = messages as string[];
  }
  if (formErrors.length > 0) result._form = formErrors;
  return result;
}

/**
 * Wrap a server action body: parse the input with the module's Zod schema, run the handler and
 * always resolve to a `Result` (doc 03 §3.2).
 */
export function action<S extends z.ZodType, T>(
  schema: S,
  handler: (input: z.output<S>) => Promise<T>,
): (input: unknown) => Promise<Result<T>> {
  return async (input) => {
    try {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: "VALIDATION_FAILED",
            message: VALIDATION_MESSAGE,
            fieldErrors: fieldErrorsOf(parsed.error),
          },
        };
      }
      return { ok: true, data: await handler(parsed.data) };
    } catch (error) {
      return { ok: false, error: await toFailure(error, "server action") };
    }
  };
}

/** Wrap a route handler: failures become `{"error":{"code","message","details"?}}` (doc 03 §3.6). */
export function route<Ctx = unknown>(
  handler: (request: Request, ctx: Ctx) => Promise<Response>,
): (request: Request, ctx: Ctx) => Promise<Response> {
  return async (request, ctx) => {
    try {
      return await handler(request, ctx);
    } catch (error) {
      const { code, message, fieldErrors } = await toFailure(error, "route handler");
      const body = fieldErrors ? { code, message, details: fieldErrors } : { code, message };
      return Response.json(
        { error: body },
        { status: statusOf(code), headers: { "cache-control": "no-store" } },
      );
    }
  };
}
