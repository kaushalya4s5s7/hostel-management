import { createHmac } from "node:crypto";

/**
 * A tiny RFC 6238 TOTP (SHA-1, 6 digits, 30 s), independent of the library under test, so the
 * tests act like an authenticator app: they read the key the setup page shows (or the
 * `otpauth://` URI) and compute the code themselves. Used by tests/db and e2e.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;

/** Base32 (RFC 4648) to bytes; spaces, hyphens, padding and case are ignored. */
export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("not base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The base32 key in an `otpauth://totp/...?secret=...` URI. */
export function keyFromUri(uri: string): string {
  const secret = new URL(uri).searchParams.get("secret");
  if (!secret) throw new Error("no secret in the URI");
  return secret;
}

/** The time step `at` falls in. */
export function totpStep(at: number = Date.now()): number {
  return Math.floor(at / 1000 / TOTP_PERIOD_SECONDS);
}

/** The 6-digit code for a base32 key at a time step (default: now). */
export function totpCode(base32Key: string, step: number = totpStep()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(base32Key)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary =
    ((digest[offset]! & 127) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}

const lastStepUsed = new Map<string, number>();

/**
 * A code that hasn't been used yet for this key in this process: each TOTP is accepted once
 * (replay protection), and the verifier also accepts the next step's code, so when the current
 * step was already used the next one is taken. When both are used it waits for the clock.
 */
export async function unusedTotpCode(base32Key: string): Promise<string> {
  for (;;) {
    const now = totpStep();
    const last = lastStepUsed.get(base32Key) ?? -1;
    const step = last < now ? now : last + 1;
    if (step <= now + 1) {
      lastStepUsed.set(base32Key, step);
      return totpCode(base32Key, step);
    }
    const nextStepAt = (now + 1) * TOTP_PERIOD_SECONDS * 1000;
    await new Promise((resolve) => setTimeout(resolve, nextStepAt - Date.now() + 50));
  }
}
