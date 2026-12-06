/** What replaces a sensitive value in logs and audit snapshots. */
export const REDACTED = "[redacted]";

/**
 * Field-name fragments that mark personal or secret data (doc 06 §6.6, N12). Matching ignores
 * case and separators, so `Authorization`, `accessToken`, `set-cookie` and `phone_number` match.
 */
const SENSITIVE = ["password", "token", "secret", "authorization", "cookie", "email", "phone"];

const MAX_DEPTH = 8;

/**
 * Error fields that quote the values a database statement carried: drizzle's `params`, and pg's
 * `detail` (`Key (email)=(…) already exists`), `hint`, `where` and `internalQuery`. The SQL text
 * (`query`), SQLSTATE `code`, `constraint`, `table` and `column` stay: they name, not quote.
 */
const VALUE_BEARING_ERROR_FIELDS = new Set([
  "params",
  "parameters",
  "detail",
  "hint",
  "where",
  "internalquery",
]);

/** drizzle's DrizzleQueryError appends the parameters to its message: "Failed query: …\nparams: …". */
const PARAMS_SUFFIX = /\nparams: [\s\S]*$/;

/** pg quotes the rejected value: `invalid input syntax for type uuid: "…"`. */
const QUOTED_INPUT = /^(invalid input (?:syntax|value) for [^:\n]+): [\s\S]*$/;

/** An e-mail address quoted anywhere in a message. */
const EMAIL_ADDRESS = /[^\s"'`<>()[\],;:=]+@[^\s"'`<>()[\],;:=]+\.[a-z]{2,}/gi;

/** An error (or library) message without the statement values or e-mail addresses it quotes. */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(PARAMS_SUFFIX, `\nparams: ${REDACTED}`)
    .replace(QUOTED_INPUT, `$1: ${REDACTED}`)
    .replace(EMAIL_ADDRESS, REDACTED);
}

/** The stack with its header (`Name: message`) carrying the sanitised message. */
function sanitizeStack(stack: string, message: string, clean: string): string {
  if (clean === message) return stack;
  const at = stack.indexOf(message);
  if (at >= 0) return stack.slice(0, at) + clean + stack.slice(at + message.length);
  // The message isn't in the stack verbatim: keep no part of it that might quote a value.
  return clean;
}

/**
 * An error as a plain object: type, message and stack without the statement values a database
 * error quotes, and without its value-bearing fields (N12, R41).
 */
function errorSource(error: Error): Record<string, unknown> {
  const message = sanitizeErrorMessage(error.message);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(error as unknown as Record<string, unknown>)) {
    if (!VALUE_BEARING_ERROR_FIELDS.has(key.toLowerCase())) out[key] = item;
  }
  // drizzle's DrizzleQueryError keeps the default name "Error": its class says more.
  const type = error.name === "Error" ? error.constructor.name || error.name : error.name;
  return {
    ...out,
    type,
    message,
    stack:
      error.stack === undefined ? undefined : sanitizeStack(error.stack, error.message, message),
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  };
}

function isSensitive(key: string): boolean {
  const normalised = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE.some((fragment) => normalised.includes(fragment));
}

/**
 * A copy of `value` with sensitive fields replaced by `[redacted]`, at every depth up to a
 * bound (arrays don't count as a level). Errors become plain objects that keep type, message
 * and stack, minus the statement values a database error quotes (`errorSource`). Cycles become `[circular]`. The input is never mutated.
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
      value instanceof Error ? errorSource(value) : (value as Record<string, unknown>);

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) {
      out[key] = isSensitive(key) ? REDACTED : walk(item, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}
