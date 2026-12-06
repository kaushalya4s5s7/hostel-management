import { z } from "zod";

/** Limits come from env (`PAGE_SIZE`, `MAX_PAGE_SIZE`; doc 01 A5, doc 02). */
export interface PageLimits {
  pageSize: number;
  maxPageSize: number;
}

export interface Page {
  page: number;
  pageSize: number;
  offset: number;
}

type Params = URLSearchParams | Record<string, string | string[] | undefined>;

const positiveInt = z
  .string()
  .regex(/^[1-9][0-9]{0,8}$/, { error: "Must be a whole number of 1 or more" })
  .transform(Number);

/**
 * Parse `page` and `pageSize` from search params. A page size above the maximum is clamped;
 * zero, negative, fractional, non-numeric or repeated values throw a `ZodError`, which the
 * `action()` / `route()` wrappers turn into `VALIDATION_FAILED`.
 */
export function parsePagination(params: Params, limits: PageLimits): Page {
  const read = (key: string) =>
    params instanceof URLSearchParams ? (params.get(key) ?? undefined) : params[key];

  const schema = z.object({
    page: positiveInt.optional().default(1),
    pageSize: positiveInt
      .optional()
      .default(limits.pageSize)
      .transform((size) => Math.min(size, limits.maxPageSize)),
  });
  const { page, pageSize } = schema.parse({ page: read("page"), pageSize: read("pageSize") });
  return { page, pageSize, offset: (page - 1) * pageSize };
}
