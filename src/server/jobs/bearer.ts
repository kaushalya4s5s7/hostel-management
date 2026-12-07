import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether the request carries `Authorization: Bearer <secret>`. Both sides are hashed first, so
 * the comparison is constant time whatever the lengths (ADR-023).
 */
export function hasBearer(request: Request, secret: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  const given = createHash("sha256")
    .update(match?.[1] ?? "")
    .digest();
  const wanted = createHash("sha256").update(secret).digest();
  return timingSafeEqual(given, wanted) && match !== null;
}
