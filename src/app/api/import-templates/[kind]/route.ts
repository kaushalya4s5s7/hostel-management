import { AppError, route } from "@/server/errors";
import { getCtx } from "@/server/identity";
import { importTemplate } from "@/server/imports";

const HIDDEN = new Set(["NOT_FOUND", "UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED"]);

function notFound(): Response {
  return Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that." } },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

/**
 * `GET /api/import-templates/:kind?format=csv|xlsx&org=<slug>` (doc 03 §3.4, spec bulk-import
 * AC1): `import.manage` and the kind rule (an accountant: opening balances only). Signed out,
 * no `org`, another organisation's slug, a role without the right and an unknown kind are all
 * the same 404. The file is served as an attachment.
 */
export const GET = route(
  async (request: Request, ctx: RouteContext<"/api/import-templates/[kind]">) => {
    try {
      const { kind } = await ctx.params;
      const url = new URL(request.url);
      const orgSlug = url.searchParams.get("org");
      if (!orgSlug) return notFound();
      const file = await importTemplate(await getCtx(orgSlug), {
        kind,
        format: url.searchParams.get("format") ?? "csv",
      });
      return new Response(file.bytes as BodyInit, {
        headers: {
          "content-type": file.contentType,
          "content-disposition": `attachment; filename="${file.fileName}"`,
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
