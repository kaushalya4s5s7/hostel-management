import { auth, withRetryAfter } from "@/server/identity";

/**
 * Better Auth's routes under `/api/auth/*` (doc 03 §3.4): sign-in, sign-out, email codes,
 * sessions. Each call reads the request, so it is rendered per request. Node.js runtime only.
 * Every 429 carries `Retry-After` (doc 03 §3.6).
 */
export async function GET(request: Request): Promise<Response> {
  return withRetryAfter(await auth().handler(request));
}

export async function POST(request: Request): Promise<Response> {
  return withRetryAfter(await auth().handler(request));
}
