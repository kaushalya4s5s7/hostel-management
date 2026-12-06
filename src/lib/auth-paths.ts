/**
 * Which routes need a signed-in user, and the session cookie's names: what the proxy checks
 * (cookie presence only). Where to return after sign-in is `src/lib/next-path.ts`. Pure.
 */

/** Better Auth's session cookie; `__Secure-` prefixed when cookies are Secure (production). */
export const SESSION_COOKIE = "better-auth.session_token";
const SESSION_COOKIE_NAMES = [SESSION_COOKIE, `__Secure-${SESSION_COOKIE}`];

/** Route prefixes that need a signed-in user (organisation, picker, portal, account). */
const SIGNED_IN_PREFIXES = ["/o", "/orgs", "/portal", "/account"];

export function requiresSignIn(pathname: string): boolean {
  return SIGNED_IN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function hasSessionCookie(cookieNames: Iterable<string>): boolean {
  for (const name of cookieNames) if (SESSION_COOKIE_NAMES.includes(name)) return true;
  return false;
}
