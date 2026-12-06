import { z } from "zod";
import { parsePagination, type Page, type PageLimits } from "@/lib/pagination";
import { AppError, type FieldErrors } from "../errors";
import { isAuditAction, type AuditAction } from "./actions";

/** What the activity page asks for: a page, and optionally one actor and one action (AC14). */
export interface ActivityQuery extends Page {
  /** A user id; the service accepts only members of the organisation. */
  actor: string | null;
  action: AuditAction | null;
}

type Params = Record<string, string | string[] | undefined>;

/** Better Auth user ids: random alphanumerics (and `-`/`_` in our test ids). */
const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

const MESSAGES = {
  actor: "Choose a person from the list.",
  action: "Choose an action from the list.",
} as const;

/** One optional value: absent or empty means "no filter"; repeated means invalid. */
function single(value: string | string[] | undefined): string | null | undefined {
  if (Array.isArray(value)) return undefined;
  return value === undefined || value === "" ? null : value;
}

const filters = z.object({
  actor: z.string({ error: MESSAGES.actor }).regex(USER_ID, { error: MESSAGES.actor }).nullable(),
  action: z
    .string({ error: MESSAGES.action })
    .refine(isAuditAction, { error: MESSAGES.action })
    .nullable(),
});

/**
 * Parse the activity page's search params. Page and page size follow the foundation's
 * `parsePagination` (A5); `actor` must look like a user id and `action` must be a catalogued
 * audit action. Anything else throws `AppError("VALIDATION_FAILED")` naming the fields, which
 * the page shows inline.
 */
export function parseActivityQuery(params: Params, limits: PageLimits): ActivityQuery {
  const fieldErrors: FieldErrors = {};
  let page: Page | undefined;
  try {
    page = parsePagination(params, limits);
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    for (const issue of error.issues) {
      const key = String(issue.path[0] ?? "page");
      (fieldErrors[key] ??= []).push(issue.message);
    }
  }
  const parsed = filters.safeParse({
    actor: single(params.actor),
    action: single(params.action),
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]);
      (fieldErrors[key] ??= []).push(issue.message);
    }
  }
  if (!page || !parsed.success) {
    throw new AppError("VALIDATION_FAILED", "Some filters need attention.", fieldErrors);
  }
  return {
    ...page,
    actor: parsed.data.actor,
    action: parsed.data.action as AuditAction | null,
  };
}
