import { connection } from "next/server";
import { AppError, route } from "@/server/errors";
import { env } from "@/server/env";
import { runJobs } from "@/server/jobs";
import { hasBearer } from "@/server/jobs/bearer";

// A runner call works for JOB_BATCH_SECONDS (at most 50), plus time to finish its chunk. Route
// segment config must be a literal, so this is the largest batch plus 15 seconds.
export const maxDuration = 65;

/**
 * `POST /api/jobs/run` (ADR-023, doc 03 §3.4): the scheduler's call, every 5 minutes. Bearer
 * `JOB_RUNNER_SECRET`, compared in constant time. Works for at most `JOB_BATCH_SECONDS` and
 * answers 200 `{processed, remaining}`. A missing or wrong secret is 401 and nothing runs; with
 * no secret configured (development, test) the route does not exist (404). Any other method is
 * 405.
 */
export const POST = route(async (request: Request) => {
  // Render per request: the answer depends on the secret and on the database.
  await connection();
  const config = env();
  if (!config.JOB_RUNNER_SECRET) throw new AppError("NOT_FOUND", "We couldn't find that.");
  if (!hasBearer(request, config.JOB_RUNNER_SECRET)) {
    throw new AppError("UNAUTHENTICATED", "Unauthorized.");
  }
  const result = await runJobs({
    budgetMs: config.JOB_BATCH_SECONDS * 1000,
    limits: config,
  });
  return Response.json(result, { headers: { "cache-control": "no-store" } });
});

function notAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
