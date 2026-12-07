import { AppError, route } from "@/server/errors";
import { getCtx, getPortalRouteCtx, type Ctx } from "@/server/identity";
import { authorizeDownload } from "@/server/residents";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

/**
 * The staff context of the organisation, or (for a resident, whose organisation comes from their
 * membership) the portal context when it is the same organisation: a resident downloads their
 * own documents (resident-portal-03, A143).
 */
async function contextFor(orgSlug: string): Promise<Ctx> {
  try {
    return await getCtx(orgSlug);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "NOT_FOUND") throw error;
  }
  const portal = await getPortalRouteCtx();
  if (portal.orgSlug !== orgSlug) throw new AppError("NOT_FOUND", "We couldn't find that.");
  return portal;
}

/**
 * `GET /api/documents/:id?org=<slug>` (doc 03 §3.4, AC5): `authorize()` first, then a 302 to a
 * 60 second presigned GET served as an attachment; the bytes never pass through the app.
 * Another organisation's document, one the role may not see (an ID proof for a warden) and a
 * signed-out request are all the same 404. A resident (no staff membership in `org`) is served
 * through the portal context, for their own documents only. The organisation comes from the `org` query
 * parameter because a person may belong to several; a missing one is a 404 too. Viewing an ID
 * proof is audited by the service. The redirect URL is never logged.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/documents/[documentId]">) => {
    try {
      const { documentId } = await ctx.params;
      const orgSlug = new URL(request.url).searchParams.get("org");
      if (!orgSlug) return notFound();
      const { url } = await authorizeDownload(await contextFor(orgSlug), documentId);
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
