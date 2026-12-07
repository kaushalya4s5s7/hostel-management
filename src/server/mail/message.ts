/** The messages this product sends (spec identity-and-access, Email). */
export const MAIL_KINDS = [
  "verification_code",
  "reset_code",
  "staff_invitation",
  // --- track A (residents) ---
  "resident_invitation",
  // --- end track A ---
  // feature 8 (maintenance)
  "ticket_emergency",
  // communications
  "announcement",
  "announcement_urgent",
  // communications part 2
  "dues_reminder",
] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

/** What a template produces: everything but the recipient. */
export type MailContent = {
  kind: MailKind;
  subject: string;
  text: string;
  html?: string;
};

export type MailMessage = MailContent & {
  to: string;
  /** The organisation the message concerns, for the log line (never the address). */
  orgId?: string;
  /**
   * The message concerns the demo organisation (ADR-017, ADR-021): it is captured in every
   * environment and never handed to SES. The caller knows the organisation, so it sets this.
   */
  demo?: boolean;
  /**
   * Delivery-log mail only (communications part 2): the ids SES echoes back in bounce events,
   * so the event reaches one delivery of one organisation. Ids only, never names or addresses.
   */
  tags?: { org: string; delivery: string };
};

/**
 * One delivery backend. `send` throws when the message was not accepted, and may return the
 * provider's message id (SES `MessageId`; `captured` for the capture backend).
 */
export interface Mailer {
  send(message: MailMessage): Promise<string | void>;
}

/** Why a send failed, as a code: never the provider's message (it can quote the address). */
export const MAIL_ERROR_CODES = ["MAIL_REJECTED", "MAIL_UNAVAILABLE", "NO_ADDRESS"] as const;
export type MailErrorCode = (typeof MAIL_ERROR_CODES)[number];

/** The outcome of `deliverMail`: the provider's message id, or an error code. */
export type MailResult =
  { ok: true; providerMessageId: string } | { ok: false; errorCode: MailErrorCode };
