import { connection } from "next/server";
import { route } from "@/server/errors";
import { checkReadiness } from "@/server/health/readiness";
import { requestLogger } from "@/server/logger";

const noStore = { "cache-control": "no-store" };

/**
 * Readiness: dependencies reachable within 3 s (doc 03 §3.4). Errors go to the log only; an
 * unexpected failure still answers with the error envelope via `route()`.
 */
export const GET = route(async () => {
  await connection();
  const readiness = await checkReadiness();
  if (readiness.ready) {
    return Response.json({ status: "ready", checks: readiness.checks }, { headers: noStore });
  }
  const log = await requestLogger();
  const reason =
    readiness.checks.database === "failed"
      ? "READINESS_DATABASE_FAILED"
      : "READINESS_STORAGE_FAILED";
  log.warn({ err: readiness.error, reason }, "readiness check failed");
  return Response.json(
    { status: "not_ready", checks: readiness.checks },
    { status: 503, headers: noStore },
  );
});
