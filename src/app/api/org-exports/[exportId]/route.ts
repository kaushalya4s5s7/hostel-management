import { exportDownload } from "@/server/export";
import { AppError, route } from "@/server/errors";
import { getCtx } from "@/server/identity";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

/**
 * `GET /api/org-exports/:id?org=<slug>` (doc 03 §3.4, spec subscriptions-part-2 AC4):
 * `authorize(org.export)` first, then a 302 to a 60 second presigned GET served as an
 * attachment (`application/zip`); the bytes never pass through the app. Signed out, no `org`,
 * a non-owner, a support operator, another organisation's export, one that is running, failed,
 * expired or purged: all the same 404. The download is audited by the service; the redirect
 * URL is never logged.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/org-exports/[exportId]">) => {
    try {
      const { exportId } = await ctx.params;
      const orgSlug = new URL(request.url).searchParams.get("org");
      if (!orgSlug) return notFound();
      const { url } = await exportDownload(await getCtx(orgSlug), exportId);
      return new Response(null, {
        status: 302,
        headers: {
          location: url,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    } catch (error) {
      if (error instanceof AppError && HIDDEN.has(error.code)) return notFound();
      throw error;
    }
  },
);
