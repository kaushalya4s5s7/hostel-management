import { authorizeExpenseReceiptDownload } from "@/server/expenses";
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
 * `GET /api/expense-receipts/:documentId?org=<slug>` (spec dashboard-and-reports): staff session
 * and `authorize(report.finance)` on the expense's property first, then a 302 to a 60 second
 * presigned GET served as an attachment; the bytes never pass through the app. A signed-out
 * request, a missing `org`, another organisation's receipt, a property outside the scope, a role
 * without `report.finance`, a pending upload and an unknown id are all the same 404. This route
 * serves expense receipts and nothing else. The redirect URL is never logged.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/expense-receipts/[documentId]">) => {
    try {
      const { documentId } = await ctx.params;
      const orgSlug = new URL(request.url).searchParams.get("org");
      if (!orgSlug) return notFound();
      const { url } = await authorizeExpenseReceiptDownload(await getCtx(orgSlug), documentId);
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
