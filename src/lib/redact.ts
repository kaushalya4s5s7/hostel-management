/** What replaces a sensitive value in logs and audit snapshots. */
export const REDACTED = "[redacted]";

/**
 * Field-name fragments that mark personal or secret data (doc 06 §6.6, N12). Matching ignores
 * case and separators, so `Authorization`, `accessToken`, `set-cookie` and `phone_number` match.
 */
const SENSITIVE = ["password", "token", "secret", "authorization", "cookie", "email", "phone"];

const MAX_DEPTH = 8;

function isSensitive(key: string): boolean {
  const normalised = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE.some((fragment) => normalised.includes(fragment));
}

/**
 * A copy of `value` with sensitive fields replaced by `[redacted]`, at every depth up to a
 * bound (arrays don't count as a level). Errors become plain objects that keep type, message
 * and stack. Cycles become `[circular]`. The input is never mutated.
 */
export function redact(value: unknown): unknown {
  return walk(value, 0, new WeakSet());
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[truncated]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => walk(item, depth, seen));
    if (value instanceof Date) return value;

    const source: Record<string, unknown> =
      value instanceof Error
        ? {
            ...(value as unknown as Record<string, unknown>),
            type: value.name,
            message: value.message,
            stack: value.stack,
            ...(value.cause === undefined ? {} : { cause: value.cause }),
          }
        : (value as Record<string, unknown>);

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) {
      out[key] = isSensitive(key) ? REDACTED : walk(item, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}
