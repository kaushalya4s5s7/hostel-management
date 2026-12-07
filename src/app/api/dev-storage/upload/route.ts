import { route } from "@/server/errors";
import { getLocalStorage } from "@/server/files";

const NOT_FOUND = () => new Response(null, { status: 404 });

/**
 * The local backend's stand-in for a presigned POST (spec residents "Storage backends"): a
 * multipart form with the signed `token`, the `Content-Type` and the `file`. 404 in production
 * and whenever the backend is not `local`; 403 for a bad, expired or mismatching token.
 */
export const POST = route(async (request: Request) => {
  const storage = getLocalStorage();
  if (!storage) return NOT_FOUND();
  const form = await request.formData();
  const token = form.get("token");
  const contentType = form.get("Content-Type");
  const file = form.get("file");
  if (typeof token !== "string" || typeof contentType !== "string" || !(file instanceof File)) {
    return new Response(null, { status: 400 });
  }
  const stored = await storage.acceptUpload(
    token,
    contentType,
    new Uint8Array(await file.arrayBuffer()),
  );
  return new Response(null, { status: stored ? 204 : 403 });
});
