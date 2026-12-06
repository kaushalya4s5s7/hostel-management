import { z } from "zod";
import commonPasswords from "./common-passwords.json";

/**
 * The password policy (A8, ADR-004: NIST SP 800-63B-4). One rule set for every place a
 * password is chosen: sign-up, invitation acceptance, reset and change. The server applies it
 * whatever the client sends (`signUpOwner`, the Better Auth hook in `auth.ts`).
 *
 * - 15+ characters for single-factor accounts; 8+ for accounts protected by MFA or holding a
 *   role that requires it (owner, admin, platform roles).
 * - At most 128 characters; any printable characters and spaces (passphrases); no composition
 *   rules and no expiry.
 * - Not on the common-password list: `common-passwords.json` is the NCSC "100k most used
 *   passwords" list (SecLists, MIT), reduced to its lower-cased entries of 8+ printable ASCII
 *   characters, since shorter ones fail the length rule anyway. Compared ignoring case.
 *
 * Lengths count Unicode code points, so a passphrase in Hindi is not penalised for using
 * characters outside the Basic Multilingual Plane.
 */
export const PASSWORD_MAX_LENGTH = 128;
const SINGLE_FACTOR_MIN = 15;
const MFA_MIN = 8;

const COMMON = new Set<string>(commonPasswords as string[]);
const CONTROL = /\p{Cc}/u;

export type PasswordCheck = { ok: true } | { ok: false; code: "WEAK_PASSWORD"; message: string };

export function minimumPasswordLength(hasMfa: boolean): number {
  return hasMfa ? MFA_MIN : SINGLE_FACTOR_MIN;
}

/** The policy as a plain check: the first broken rule, in words a user can act on. */
export function checkPassword(password: string, hasMfa: boolean): PasswordCheck {
  const length = [...password].length;
  const minimum = minimumPasswordLength(hasMfa);
  const weak = (message: string): PasswordCheck => ({ ok: false, code: "WEAK_PASSWORD", message });
  if (length < minimum) {
    return weak(
      `Use at least ${minimum} characters. A phrase of 3–4 words, like "blue mango rides daily", is easy to remember.`,
    );
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return weak(`Use at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  if (CONTROL.test(password)) {
    return weak("Use letters, numbers, spaces and symbols only (no tabs or line breaks).");
  }
  if (COMMON.has(password.toLowerCase())) {
    return weak("This password is too common and easy to guess. Choose a less predictable phrase.");
  }
  return { ok: true };
}

/** The same policy as a Zod schema, for forms. */
export function passwordSchema(hasMfa: boolean) {
  return z.string().superRefine((password, ctx) => {
    const result = checkPassword(password, hasMfa);
    if (!result.ok) {
      ctx.addIssue({ code: "custom", message: result.message, params: { code: result.code } });
    }
  });
}
