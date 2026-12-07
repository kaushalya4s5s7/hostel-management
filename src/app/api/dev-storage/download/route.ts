import { route } from "@/server/errors";
import { attachment, getLocalStorage } from "@/server/files";

/**
 * The local backend's stand-in for a presigned GET: the file behind a signed, expiring `token`,
 * as an attachment with `nosniff`. 404 in production and whenever the backend is not `local`,
 * and for a bad or expired token.
 */
export const GET = route(async (request: Request) => {
  const storage = getLocalStorage();
  const token = new URL(request.url).searchParams.get("token");
  const file = storage && token ? await storage.serveDownload(token) : null;
  if (!file) return new Response(null, { status: 404 });
  return new Response(Buffer.from(file.bytes), {
    headers: {
      "content-type": file.contentType,
      "content-disposition": attachment(file.fileName),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
});
