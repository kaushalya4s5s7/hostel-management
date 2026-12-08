import { connection } from "next/server";
import { resetDemo } from "@/server/demo";
import { AppError, route } from "@/server/errors";
import { env } from "@/server/env";
import { hasBearer } from "@/server/jobs/bearer";

// Like the jobs route: the reset seeds every feature's demo data in one call.
export const maxDuration = 65;

/**
 * `POST /api/demo/reset` (release AC7, ADR-017): the scheduler's nightly call. Bearer
 * `JOB_RUNNER_SECRET`, compared in constant time. Retires the demo organisation, seeds a fresh
 * one and answers 200 `{orgId, slug, retiredOrgId}`; a second call the same day does nothing
 * (`retiredOrgId: null`) unless it carries `?force=1`, which rotates again. A missing or wrong secret is 401 and nothing changes; without
 * `DEMO_MODE=true` or with no secret configured the route does not exist (404). Any other
 * method is 405.
 */
export const POST = route(async (request: Request) => {
  await connection();
  const config = env();
  if (!config.DEMO_MODE || !config.JOB_RUNNER_SECRET) {
    throw new AppError("NOT_FOUND", "We couldn't find that.");
  }
  if (!hasBearer(request, config.JOB_RUNNER_SECRET)) {
    throw new AppError("UNAUTHENTICATED", "Unauthorized.");
  }
  // `?force=1`: the live end-to-end suite's last call (review-round-1 AC3).
  const force = new URL(request.url).searchParams.get("force") === "1";
  const result = await resetDemo({ keepDays: config.DEMO_RETIRED_KEEP_DAYS, force });
  return Response.json(
    { orgId: result.orgId, slug: result.slug, retiredOrgId: result.retiredOrgId },
    { headers: { "cache-control": "no-store" } },
  );
});

function notAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
