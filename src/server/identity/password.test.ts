import { describe, expect, it } from "vitest";
import commonPasswords from "./common-passwords.json";
import { checkPassword, minimumPasswordLength, passwordSchema } from "./password";

/** A password of exactly `length` code points that is on no list (not a dictionary word). */
function made(length: number): string {
  const unit = "qz7 vk9 ";
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 1) + "x";
}

describe("passwordSchema (ADR-004, A8)", () => {
  // AC2
  it("single-factor accounts need 15 characters: 14 rejected, 15 accepted", () => {
    expect(passwordSchema(false).safeParse(made(14)).success).toBe(false);
    expect(passwordSchema(false).safeParse(made(15)).success).toBe(true);
    expect(minimumPasswordLength(false)).toBe(15);
  });

  // AC2
  it("MFA-protected accounts need 8 characters: 7 rejected, 8 accepted", () => {
    expect(passwordSchema(true).safeParse(made(7)).success).toBe(false);
    expect(passwordSchema(true).safeParse(made(8)).success).toBe(true);
    expect(minimumPasswordLength(true)).toBe(8);
  });

  // AC2
  it("accepts 128 characters and rejects 129, for either kind of account", () => {
    for (const hasMfa of [true, false]) {
      expect(passwordSchema(hasMfa).safeParse(made(128)).success).toBe(true);
      expect(passwordSchema(hasMfa).safeParse(made(129)).success).toBe(false);
    }
  });

  // AC2: length is counted in characters, not UTF-16 units, so non-ASCII is not penalised.
  it("accepts spaces and non-ASCII printable characters", () => {
    expect(passwordSchema(false).safeParse("blue mango rides daily").success).toBe(true);
    expect(passwordSchema(false).safeParse("नीला आम रोज़ चलता है").success).toBe(true);
    expect(passwordSchema(true).safeParse("café ñandú ☕🙂").success).toBe(true);
    // 15 characters, each an astral emoji (two UTF-16 units): long enough.
    expect(passwordSchema(false).safeParse("🙂".repeat(15)).success).toBe(true);
    expect(passwordSchema(false).safeParse("🙂".repeat(14)).success).toBe(false);
  });

  // AC2: control characters are not printable.
  it("rejects control characters such as tab, newline and NUL", () => {
    for (const control of ["\t", "\n", "\u0000", "\u007f"]) {
      expect(passwordSchema(true).safeParse(`blue mango${control}rides`).success).toBe(false);
    }
  });

  // AC2: no composition rules (NIST SP 800-63B-4).
  it("does not require digits, capitals or symbols", () => {
    expect(passwordSchema(false).safeParse("purple elephants dance").success).toBe(true);
  });

  // AC2
  it("rejects a password on the common list with WEAK_PASSWORD and says why, ignoring case", () => {
    for (const common of ["password123", "Password123", "QWERTYUIOP", "iloveyou123"]) {
      const result = checkPassword(common, true);
      expect(result).toMatchObject({ ok: false, code: "WEAK_PASSWORD" });
      if (!result.ok) expect(result.message).toMatch(/common/i);
      expect(passwordSchema(true).safeParse(common).success).toBe(false);
    }
  });

  // AC2: every rule gives WEAK_PASSWORD with a message that says what to change.
  it("explains a short password with the minimum for the account", () => {
    const short = checkPassword(made(10), false);
    expect(short).toMatchObject({ ok: false, code: "WEAK_PASSWORD" });
    if (!short.ok) expect(short.message).toMatch(/15 characters/);
    const long = checkPassword(made(129), true);
    if (!long.ok) expect(long.message).toMatch(/128 characters/);
    expect(checkPassword(made(10), true)).toEqual({ ok: true });
  });
});

describe("common-password list (data file)", () => {
  // AC2: only entries a length rule would not already reject are worth shipping.
  it("is a sorted, de-duplicated list of lower-case printable entries of 8+ characters", () => {
    const list = commonPasswords as string[];
    expect(list.length).toBeGreaterThan(10_000);
    expect(new Set(list).size).toBe(list.length);
    expect([...list].sort()).toEqual(list);
    for (const entry of list) {
      expect(entry.length).toBeGreaterThanOrEqual(8);
      expect(entry).toBe(entry.toLowerCase());
      expect(entry).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});
