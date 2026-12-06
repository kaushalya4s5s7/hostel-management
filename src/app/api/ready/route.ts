import { connection } from "next/server";
import { checkReadiness } from "@/server/health/readiness";
import { requestLogger } from "@/server/logger";

const noStore = { "cache-control": "no-store" };

/** Readiness: dependencies reachable within 3 s (doc 03 §3.4). Errors go to the log only. */
export async function GET(): Promise<Response> {
  await connection();
  const readiness = await checkReadiness();
  if (readiness.ready) {
    return Response.json({ status: "ready", checks: readiness.checks }, { headers: noStore });
  }
  const log = await requestLogger();
  log.warn({ err: readiness.error, reason: "READINESS_DATABASE_FAILED" }, "readiness check failed");
  return Response.json(
    { status: "not_ready", checks: readiness.checks },
    { status: 503, headers: noStore },
  );
}
