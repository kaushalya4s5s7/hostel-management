import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, signInPath } from "@/lib/next-path";
import { hasSessionCookie, requiresSignIn } from "@/lib/auth-paths";
import { CLIENT_IP_HEADER, clientIpFromForwardedFor } from "@/lib/client-ip";
import { REQUEST_ID_HEADER, resolveRequestId } from "@/lib/request-id";
import {
  NONCE_HEADER,
  securityHeaders,
  uploadOriginOf,
  type SecurityMode,
} from "@/lib/security-headers";
import { env } from "@/server/env";

function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

function securityMode(): SecurityMode {
  if (process.env.NODE_ENV === "development") return "development";
  return env().APP_ENV === "production" ? "production" : "local";
}

/**
 * Runs before every page, route handler and 404 (doc 04 §4.4). No I/O: it stamps the request
 * id (A3) and the security headers with a fresh CSP nonce (AC15). The CSP also goes on the
 * forwarded request, which is where Next.js finds the nonce to put on its scripts. The requested
 * path goes on it too: getCtx() returns signed-out visitors to it after sign-in (AC8).
 *
 * It also owns two identity details (identity-and-access-03): the client address header that
 * rate limits key on (always overwritten here, so a client can't forge it), and the redirect
 * of a signed-out visit to an app route to `/sign-in?next=…`. That check is cookie presence
 * only; whether the session is valid is decided per request by the server (getCtx, ticket 04).
 */
export function proxy(request: NextRequest): NextResponse {
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
  const nonce = newNonce();
  const headers = securityHeaders({
    nonce,
    mode: securityMode(),
    uploadOrigin: uploadOriginOf(env()),
  });
  const csp = headers["Content-Security-Policy"] ?? "";

  const { pathname, search } = request.nextUrl;
  if (
    requiresSignIn(pathname) &&
    !hasSessionCookie(request.cookies.getAll().map((cookie) => cookie.name))
  ) {
    const redirect = NextResponse.redirect(
      new URL(signInPath(`${pathname}${search}`), request.url),
    );
    redirect.headers.set(REQUEST_ID_HEADER, requestId);
    for (const [name, value] of Object.entries(headers)) redirect.headers.set(name, value);
    return redirect;
  }

  const forwarded = new Headers(request.headers);
  forwarded.set(REQUEST_ID_HEADER, requestId);
  forwarded.set(NONCE_HEADER, nonce);
  forwarded.set("content-security-policy", csp);
  forwarded.set(REQUEST_PATH_HEADER, pathname + search);
  const clientIp = clientIpFromForwardedFor(
    request.headers.get("x-forwarded-for"),
    env().TRUSTED_PROXY_HOPS,
  );
  if (clientIp) forwarded.set(CLIENT_IP_HEADER, clientIp);
  else forwarded.delete(CLIENT_IP_HEADER);

  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  // Everything except build assets and the favicon, which carry no request worth tracing.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
