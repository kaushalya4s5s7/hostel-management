import { AppError, route } from "@/server/errors";
import { getCtx } from "@/server/identity";
import { authorizeExportDownload } from "@/server/reports";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: HEADERS },
  );
}

/**
 * `GET /api/exports/:exportId?org=<slug>` (spec dashboard-and-reports, A136): only the member who
 * asked, while they still hold the report's permissions and scope. A ready export within
 * `EXPORT_KEEP_DAYS` is a 302 to a 60 second presigned attachment (audited); a queued or running
 * one is 202 `{"status":"pending"}`; everything else (signed out, no `org`, another
 * organisation, another member, lost permission or scope, failed, expired, unknown) is the same
 * 404. The redirect URL is never logged.
 */
export const GET = route(async (request: Request, ctx: RouteContext<"/api/exports/[exportId]">) => {
  try {
    const { exportId } = await ctx.params;
    const orgSlug = new URL(request.url).searchParams.get("org");
    if (!orgSlug) return notFound();
    const result = await authorizeExportDownload(await getCtx(orgSlug), exportId);
    if (result.status === "pending") {
      return Response.json({ status: "pending" }, { status: 202, headers: HEADERS });
    }
    return new Response(null, {
      status: 302,
      headers: { ...HEADERS, location: result.url, "referrer-policy": "no-referrer" },
    });
  } catch (error) {
    if (error instanceof AppError && HIDDEN.has(error.code)) return notFound();
    throw error;
  }
});
