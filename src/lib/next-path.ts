/**
 * The `next` parameter of `/sign-in?next=…` (spec identity-and-access, AC8): where to go after
 * signing in. Only a same-site path is honoured, so the sign-in page can't be used as an open
 * redirect. Shared by getCtx() (which builds it) and the sign-in flow (which follows it).
 */

/** Request header the proxy sets to the requested path + query, for getCtx's `next`. */
export const REQUEST_PATH_HEADER = "x-request-path";

const MAX_NEXT_LENGTH = 1024;

/**
 * `value` if it is a path on this site, otherwise null. Rejects absolute and protocol-relative
 * URLs, backslashes (browsers read `/\host` as `//host`), encoded slashes or backslashes at the
 * start, control characters and anything over 1024 characters.
 */
export function safeNextPath(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_NEXT_LENGTH) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^\/%(2f|5c)/i.test(value)) return null;
  // Whatever the string looks like, it must resolve to this origin.
  const base = "http://same-site.invalid";
  try {
    if (new URL(value, base).origin !== base) return null;
  } catch {
    return null;
  }
  return value;
}

/** `/sign-in`, with `next` when `path` is safe to return to. */
export function signInPath(path: string | null | undefined): string {
  const next = safeNextPath(path);
  return next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in";
}

/** The TOTP setup page (AC6), with `next` when `path` is safe to return to. */
export function mfaSetupPath(path: string | null | undefined): string {
  const next = safeNextPath(path);
  return next
    ? `/account/security/setup?next=${encodeURIComponent(next)}`
    : "/account/security/setup";
}
