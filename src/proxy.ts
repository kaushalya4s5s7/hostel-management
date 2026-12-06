import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_ID_HEADER, resolveRequestId } from "@/lib/request-id";

/**
 * Runs before every page, route handler and 404 (doc 04 §4.4). No I/O here: it only stamps the
 * request id, forwarded to the app (for logs) and returned to the client (A3).
 */
export function proxy(request: NextRequest): NextResponse {
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));

  const forwarded = new Headers(request.headers);
  forwarded.set(REQUEST_ID_HEADER, requestId);

  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

export const config = {
  // Everything except build assets and the favicon, which carry no request worth tracing.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
