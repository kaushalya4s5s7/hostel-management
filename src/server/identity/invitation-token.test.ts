import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashInvitationToken, newInvitationToken, parseInvitationToken } from "./invitation-token";

describe("invitation tokens (AC10)", () => {
  const orgId = randomUUID();

  // AC10: 32 random bytes; only the SHA-256 hash is meant for storage.
  it("is <orgId>.<32 random bytes, base64url> and hashes with SHA-256", () => {
    const { token, tokenHash } = newInvitationToken(orgId);
    const [prefix, secret] = token.split(".");
    expect(prefix).toBe(orgId);
    expect(Buffer.from(secret!, "base64url")).toHaveLength(32);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(hashInvitationToken(token));
    expect(tokenHash).not.toContain(secret!);
  });

  it("never repeats a token", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newInvitationToken(orgId).token));
    expect(tokens.size).toBe(200);
  });

  it("parses its own tokens back to the organisation and the stored hash", () => {
    const { token, tokenHash } = newInvitationToken(orgId);
    expect(parseInvitationToken(token)).toEqual({ orgId, tokenHash });
  });

  // AC11: anything else is INVITE_INVALID before any query.
  it.each([
    ["empty", ""],
    ["no secret", orgId],
    ["short secret", `${orgId}.${"a".repeat(42)}`],
    ["long secret", `${orgId}.${"a".repeat(44)}`],
    ["not a uuid", `not-an-org.${"a".repeat(43)}`],
    ["upper-case uuid", `${orgId.toUpperCase()}.${"a".repeat(43)}`],
    ["padding", `${orgId}.${"a".repeat(42)}=`],
    ["trailing slash", `${orgId}.${"a".repeat(43)}/`],
    ["sql", `${orgId}.' or 1=1 --${"a".repeat(32)}`],
  ])("rejects a malformed token (%s)", (_label, token) => {
    expect(parseInvitationToken(token)).toBeNull();
  });
});
