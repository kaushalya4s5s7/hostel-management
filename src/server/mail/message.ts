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
};

/** One delivery backend. `send` throws when the message was not accepted. */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}
