import { createHash, randomBytes } from "node:crypto";

/**
 * Invitation tokens (ADR-004, ADR-021 amendment): `<orgId>.<secret>`, the secret being 32
 * random bytes in base64url. Only the SHA-256 hash (hex) of the whole token is stored. The
 * organisation id lets acceptance read the invitation inside that organisation's tenant
 * transaction (RLS on); it is not a secret and grants nothing without the matching hash.
 */
const TOKEN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

const SECRET_BYTES = 32;

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newInvitationToken(orgId: string): { token: string; tokenHash: string } {
  const token = `${orgId.toLowerCase()}.${randomBytes(SECRET_BYTES).toString("base64url")}`;
  if (!TOKEN.test(token)) throw new Error("invitation token: invalid organisation id");
  return { token, tokenHash: hashInvitationToken(token) };
}

/** The organisation and the hash to look up, or null for anything not shaped like a token. */
export function parseInvitationToken(token: string): { orgId: string; tokenHash: string } | null {
  const match = TOKEN.exec(token);
  if (!match) return null;
  return { orgId: match[1]!, tokenHash: hashInvitationToken(token) };
}
