/*
 * Notification words (spec communications): the kinds, their labels and the audience roles,
 * shared by the services, the pages and the tests. Pure: no server imports, so client
 * components may use it. `src/server/db/schema.ts` repeats the kind list for its check
 * constraint; `src/lib/notifications.test.ts` pins the two together.
 */
import { ORG_ROLES, type OrgRole } from "./roles";

export const NOTIFICATION_KINDS = [
  "announcement",
  "announcement_urgent",
  "ticket_update",
  // part 2 (scheduled dues reminders)
  "dues_reminder",
  // payments
  "payment",
  // checkout-and-settlement
  "checkout_update",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** The label of a kind in the inbox: text, never colour alone. */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  announcement: "Announcement",
  announcement_urgent: "Urgent",
  ticket_update: "Complaint",
  dues_reminder: "Dues reminder",
  payment: "Payment",
  checkout_update: "Moving out",
};

export const ANNOUNCEMENT_TITLE_MAX = 120;
export const ANNOUNCEMENT_BODY_MAX = 5000;

/** The roles an announcement can address, in the order the form lists them. */
export const AUDIENCE_ROLES: readonly OrgRole[] = ORG_ROLES;

export const DELIVERY_STATUSES = [
  "queued",
  "sending",
  "sent",
  "failed",
  "skipped",
  "bounced",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Delivery statuses in plain words, for the delivery log. */
export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  skipped: "Skipped",
  bounced: "Bounced",
};

/** What a failure code means, in plain language (never the provider's own message). */
export const DELIVERY_ERROR_LABELS: Record<string, string> = {
  MAIL_REJECTED: "The email provider refused this message",
  MAIL_UNAVAILABLE: "The email provider was unavailable",
  NO_ADDRESS: "No email address on file",
  OPTED_OUT: "Turned announcement emails off",
  REVOKED: "No longer a member",
  // part 2
  NOT_DUE: "Nothing left to pay",
  ORG_CLOSED: "The organisation is closed",
  MAIL_BOUNCED: "The address bounced",
  MAIL_COMPLAINT: "The recipient marked it as spam",
};

export function deliveryErrorLabel(code: string | null): string {
  return (code && DELIVERY_ERROR_LABELS[code]) || "Unknown reason";
}

export const NOTIFICATION_CHANNELS = ["in_app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_CHANNEL_LABELS: Record<NotificationChannel, string> = {
  in_app: "In the app",
  email: "By email",
};

/**
 * What a user may do with a kind and channel (spec F13.3): `essential` is always on and can't be
 * turned off, `optional` is on by default and the user may turn it off, `not_offered` doesn't
 * exist (yet).
 */
export type ChannelRule = "essential" | "optional" | "not_offered";

export interface CatalogueEntry {
  label: string;
  description: string;
  in_app: ChannelRule;
  email: ChannelRule;
  /** Why an essential channel can't be turned off, in words (shown beside the disabled switch). */
  reasons: Partial<Record<NotificationChannel, string>>;
  /** Left off the preference pages: every channel is fixed, so there is nothing to choose. */
  notOnPreferencePages?: true;
}

const INBOX_REASON = "Required: the inbox is the record of what your hostel told you.";

/**
 * The notification catalogue (spec F13.3): in code, pure, used by the server and the pages. System
 * mail (verification and reset codes, invitations, emergency ticket alerts) is deliberately not
 * here: the account and safety need it.
 */
export const NOTIFICATION_CATALOGUE: Readonly<Record<NotificationKind, CatalogueEntry>> = {
  announcement: {
    label: "Announcements",
    description: "Notices your hostel publishes to your property.",
    in_app: "essential",
    email: "optional",
    reasons: { in_app: INBOX_REASON },
  },
  announcement_urgent: {
    label: "Urgent announcements",
    description: "Safety and service disruption: water, power, security.",
    in_app: "essential",
    email: "essential",
    reasons: {
      in_app: INBOX_REASON,
      email: "Required: urgent safety and service messages.",
    },
  },
  ticket_update: {
    label: "Complaint updates",
    description: "When a complaint is assigned, resolved, closed or reopened.",
    in_app: "essential",
    email: "not_offered",
    reasons: { in_app: INBOX_REASON },
  },
  dues_reminder: {
    label: "Dues reminders",
    description: "Before, on and after a due date.",
    in_app: "essential",
    email: "optional",
    reasons: { in_app: INBOX_REASON },
  },
  payment: {
    label: "Payments",
    description: "When a payment is received, recorded, reviewed or reversed.",
    in_app: "essential",
    email: "not_offered",
    reasons: { in_app: "Required: the inbox is the record of your payments." },
    // Not on the preference pages: in-app is essential and there is no payment email yet.
    notOnPreferencePages: true,
  },
  checkout_update: {
    label: "Moving out",
    description: "When your move-out settlement is ready, approved or refunded.",
    in_app: "essential",
    email: "not_offered",
    reasons: { in_app: "Required: the inbox is the record of your move-out." },
    notOnPreferencePages: true,
  },
};

/** The rule of one kind and channel pair. */
export function channelRule(kind: NotificationKind, channel: NotificationChannel): ChannelRule {
  return NOTIFICATION_CATALOGUE[kind][channel];
}

/** The kinds shown on the preference pages, in catalogue order. */
export const PREFERENCE_KINDS: readonly NotificationKind[] = NOTIFICATION_KINDS.filter(
  (kind) => !NOTIFICATION_CATALOGUE[kind].notOnPreferencePages,
);
