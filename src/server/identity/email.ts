/** Emails are compared and stored trimmed and lower-case (spec edge case: `A@X.com ` = `a@x.com`). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
