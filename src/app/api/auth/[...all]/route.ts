import { auth } from "@/server/identity";

/**
 * Better Auth's routes under `/api/auth/*` (doc 03 §3.4): sign-in, sign-out, email codes,
 * sessions. Each call reads the request, so it is rendered per request. Node.js runtime only.
 */
export async function GET(request: Request): Promise<Response> {
  return auth().handler(request);
}

export async function POST(request: Request): Promise<Response> {
  return auth().handler(request);
}
