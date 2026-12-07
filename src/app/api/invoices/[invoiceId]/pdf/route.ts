import { invoicePdfUrl } from "@/server/billing";
import { AppError, route } from "@/server/errors";
import { getCtx, getPortalRouteCtx, type Ctx } from "@/server/identity";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

/**
 * The staff context of the organisation, or (for a resident, whose organisation comes from their
 * membership) the portal context when it is the same organisation.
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
 * `GET /api/invoices/:invoiceId/pdf?org=<slug>` (doc 03 §3.4, F7.3, AC20): `authorize(ledger.view)`
 * on the invoice's property (a resident: their own invoice), then a 302 to a 60 second presigned
 * GET served as an attachment `INV-000123.pdf`; the bytes never pass through the app. A signed-out
 * request, a missing `org`, another organisation, a property outside the scope, a role without
 * `ledger.view`, another resident's invoice and an unknown id are all the same 404. A failed
 * storage write is a 503 `INTERNAL`. The redirect URL is never logged.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/invoices/[invoiceId]/pdf">) => {
    try {
      const { invoiceId } = await ctx.params;
      const orgSlug = new URL(request.url).searchParams.get("org");
      if (!orgSlug) return notFound();
      const { url } = await invoicePdfUrl(await contextFor(orgSlug), { invoiceId });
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
      if (error instanceof AppError && error.code === "INTERNAL") {
        return Response.json(
          { error: { code: "INTERNAL", message: error.message } },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      throw error;
    }
  },
);
