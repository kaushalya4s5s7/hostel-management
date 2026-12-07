import type { MailContent } from "./message";

/*
 * The validity windows are inputs, not constants: callers pass `OTP_VALID_MINUTES` and
 * `INVITATION_VALID_DAYS` from `env()`, the one source the code that enforces expiry reads too
 * (doc 02 §2.8). Templates stay free of configuration so a test can build the same message.
 */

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

function codeMessage(
  kind: MailContent["kind"],
  subject: string,
  intro: string,
  input: { code: string; validMinutes: number },
) {
  const paragraphs = [
    intro,
    `Your code is ${input.code}`,
    `It expires in ${input.validMinutes} minutes. If you did not ask for it, you can ignore this email.`,
    `— ${PRODUCT}`,
  ];
  return { kind, subject, text: paragraphs.join("\n\n"), html: html(paragraphs) };
}

export function verificationCodeMail(input: { code: string; validMinutes: number }): MailContent {
  return codeMessage(
    "verification_code",
    `Your ${PRODUCT} verification code`,
    "Use this code to verify your email address.",
    input,
  );
}

export function resetCodeMail(input: { code: string; validMinutes: number }): MailContent {
  return codeMessage(
    "reset_code",
    `Your ${PRODUCT} password reset code`,
    "Use this code to reset your password.",
    input,
  );
}

export function staffInvitationMail(input: {
  organizationName: string;
  role: string;
  link: string;
  validDays: number;
}): MailContent {
  const paragraphs = [
    `You have been invited to join ${input.organizationName} on ${PRODUCT} as ${input.role}.`,
    `Accept the invitation: ${input.link}`,
    `The link expires in ${input.validDays} days. If you were not expecting it, you can ignore this email.`,
    `— ${PRODUCT}`,
  ];
  return {
    kind: "staff_invitation",
    subject: `You're invited to join ${input.organizationName}`,
    text: paragraphs.join("\n\n"),
    html: html(paragraphs),
  };
}

// --- track A (residents) ---
/** The invitation a resident gets to finish their registration in the portal (F4.3). */
export function residentInvitationMail(input: {
  organizationName: string;
  residentName: string;
  link: string;
  validDays: number;
}): MailContent {
  const paragraphs = [
    `Hello ${input.residentName},`,
    `${input.organizationName} has set up your resident profile on ${PRODUCT}. Open the link to confirm your details, upload your ID and agreement, and accept the house rules. You can stop and come back to the same link at any time.`,
    `Start here: ${input.link}`,
    `The link expires in ${input.validDays} days. If you were not expecting it, you can ignore this email.`,
    `— ${PRODUCT}`,
  ];
  return {
    kind: "resident_invitation",
    subject: `Finish your registration with ${input.organizationName}`,
    text: paragraphs.join("\n\n"),
    html: html(paragraphs),
  };
}
// --- end track A ---

// feature 8 (maintenance)
/**
 * The alert for an emergency ticket (F12.2): who it concerns and where, with a link. It never
 * carries the description, a resident's phone, email or documents, or any token.
 */
export function ticketEmergencyMail(input: {
  organizationName: string;
  propertyName: string;
  location: string;
  category: string;
  title: string;
  link: string;
}): MailContent {
  const paragraphs = [
    `An emergency ticket was raised at ${input.propertyName} (${input.organizationName}).`,
    `Title: ${input.title}`,
    `Category: ${input.category}`,
    `Where: ${input.location}`,
    `Open the ticket: ${input.link}`,
    `— ${PRODUCT}`,
  ];
  return {
    kind: "ticket_emergency",
    subject: `Emergency at ${input.propertyName}: ${input.title}`,
    text: paragraphs.join("\n\n"),
    html: html(paragraphs),
  };
}

// communications
/**
 * One email of an announcement (F13.2): the organisation, the title and the plain-text body
 * (escaped in the HTML), a link to the inbox, and either how to change email preferences or, for
 * an urgent one, why it can't be turned off. One email per recipient: it never names another
 * recipient and carries no token.
 */
export function announcementMail(input: {
  organizationName: string;
  title: string;
  body: string;
  /** The absolute link to the recipient's inbox. */
  link: string;
  urgent: boolean;
}): MailContent {
  const footer = input.urgent
    ? "This is an urgent safety or service message, so it is sent even if you turned announcement emails off."
    : "You can turn announcement emails off in your inbox preferences.";
  const paragraphs = [
    input.organizationName,
    input.title,
    input.body,
    `Read it in your inbox: ${input.link}`,
    footer,
    `— ${PRODUCT}`,
  ];
  const htmlBody = [
    `<p>${escapeHtml(input.organizationName)}</p>`,
    `<h1 style="font-size: 18px">${escapeHtml(input.title)}</h1>`,
    `<p style="white-space: pre-wrap">${escapeHtml(input.body)}</p>`,
    `<p>${escapeHtml("Read it in your inbox:")} <a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
    `<p>${escapeHtml(footer)}</p>`,
    `<p>${escapeHtml(`— ${PRODUCT}`)}</p>`,
  ].join("\n");
  return {
    kind: input.urgent ? "announcement_urgent" : "announcement",
    subject: `${input.urgent ? "Urgent: " : ""}${input.organizationName}: ${input.title}`,
    text: paragraphs.join("\n\n"),
    html: `<!DOCTYPE html>\n<html lang="en-IN"><body style="font-family: sans-serif; line-height: 1.5">\n${htmlBody}\n</body></html>`,
  };
}

/**
 * A dues reminder (communications part 2): the fixed title, the invoice number, the due date,
 * the property and a link to the invoice after sign-in. Never the amount, the resident's name,
 * phone or address (F13.3, doc 05 §5.11: an email is read on a lock screen).
 */
export function duesReminderMail(input: {
  organizationName: string;
  /** The fixed title of the stage ("A payment is due soon"). */
  title: string;
  invoiceNumber: string;
  /** The due date as it reads ("12 Jan 2027"). */
  dueDate: string;
  propertyName: string;
  /** The absolute link to the invoice in the portal. */
  link: string;
}): MailContent {
  const footer = "You can turn dues reminder emails off in your inbox preferences.";
  const details = [
    `Invoice ${input.invoiceNumber}`,
    `Due date: ${input.dueDate}`,
    `Property: ${input.propertyName}`,
  ];
  const paragraphs = [
    input.organizationName,
    input.title,
    ...details,
    `See the details after you sign in: ${input.link}`,
    footer,
    `— ${PRODUCT}`,
  ];
  const htmlBody = [
    `<p>${escapeHtml(input.organizationName)}</p>`,
    `<h1 style="font-size: 18px">${escapeHtml(input.title)}</h1>`,
    ...details.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p>${escapeHtml("See the details after you sign in:")} <a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
    `<p>${escapeHtml(footer)}</p>`,
    `<p>${escapeHtml(`— ${PRODUCT}`)}</p>`,
  ].join("\n");
  return {
    kind: "dues_reminder",
    subject: `${input.organizationName}: ${input.title}`,
    text: paragraphs.join("\n\n"),
    html: `<!DOCTYPE html>\n<html lang="en-IN"><body style="font-family: sans-serif; line-height: 1.5">\n${htmlBody}\n</body></html>`,
  };
}
