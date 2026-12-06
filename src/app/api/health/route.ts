import { connection } from "next/server";

/** Liveness: the process answers. No dependency checks (doc 03 §3.4); readiness is /api/ready. */
export async function GET(): Promise<Response> {
  // Render per request: a prerendered response would be served even with the server down.
  await connection();
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
