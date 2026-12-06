import type { MailContent } from "./message";

/** Minutes a verification or reset code stays valid (spec: OTP 10 minutes). */
export const CODE_VALID_MINUTES = 10;
/** Days an invitation link stays valid (spec: invitation 7 days). */
export const INVITATION_VALID_DAYS = 7;

const PRODUCT = "Hostel Management";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Plain paragraphs as simple HTML; every value is escaped. */
function html(paragraphs: readonly string[]): string {
  const body = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n");
  return `<!DOCTYPE html>\n<html lang="en-IN"><body style="font-family: sans-serif; line-height: 1.5">\n${body}\n</body></html>`;
}

function codeMessage(kind: MailContent["kind"], subject: string, intro: string, code: string) {
  const paragraphs = [
    intro,
    `Your code is ${code}`,
    `It expires in ${CODE_VALID_MINUTES} minutes. If you did not ask for it, you can ignore this email.`,
    `— ${PRODUCT}`,
  ];
  return { kind, subject, text: paragraphs.join("\n\n"), html: html(paragraphs) };
}

export function verificationCodeMail(input: { code: string }): MailContent {
  return codeMessage(
    "verification_code",
    `Your ${PRODUCT} verification code`,
    "Use this code to verify your email address.",
    input.code,
  );
}

export function resetCodeMail(input: { code: string }): MailContent {
  return codeMessage(
    "reset_code",
    `Your ${PRODUCT} password reset code`,
    "Use this code to reset your password.",
    input.code,
  );
}

export function staffInvitationMail(input: {
  organizationName: string;
  role: string;
  link: string;
}): MailContent {
  const paragraphs = [
    `You have been invited to join ${input.organizationName} on ${PRODUCT} as ${input.role}.`,
    `Accept the invitation: ${input.link}`,
    `The link expires in ${INVITATION_VALID_DAYS} days. If you were not expecting it, you can ignore this email.`,
    `— ${PRODUCT}`,
  ];
  return {
    kind: "staff_invitation",
    subject: `You're invited to join ${input.organizationName}`,
    text: paragraphs.join("\n\n"),
    html: html(paragraphs),
  };
}
