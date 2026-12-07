import { createHmac, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256 of the raw bytes, as lower-case hex. */
export function hmacHex(secret: string, rawBody: Uint8Array): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Whether `signature` is the HMAC of `rawBody` under `secret`. The compare is constant-time on
 * equal-length buffers; a missing or malformed signature is a plain `false`.
 */
export function signatureMatches(
  secret: string,
  rawBody: Uint8Array,
  signature: string | null,
): boolean {
  if (!signature) return false;
  const expected = Buffer.from(hmacHex(secret, rawBody), "utf8");
  const given = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}
