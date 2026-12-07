import { AppError, route } from "@/server/errors";
import { getCtx } from "@/server/identity";
import { importReport } from "@/server/imports";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

/**
 * `GET /api/import-batches/:batchId/report?org=<slug>` (doc 03 §3.4, spec bulk-import AC6): the
 * CSV report of a batch from its dry run on. `import.manage` on the batch's property; every
 * refusal (signed out, another organisation, a role without the right, an unknown id, a batch
 * not yet validated) is the same 404.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/import-batches/[batchId]/report">) => {
    try {
      const { batchId } = await ctx.params;
      const orgSlug = new URL(request.url).searchParams.get("org");
      if (!orgSlug) return notFound();
      const report = await importReport(await getCtx(orgSlug), { batchId });
      return new Response(report.bytes as BodyInit, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${report.fileName}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      if (error instanceof AppError && HIDDEN.has(error.code)) return notFound();
      throw error;
    }
  },
);
