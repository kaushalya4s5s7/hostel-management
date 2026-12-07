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
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** The label of a kind in the inbox: text, never colour alone. */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  announcement: "Announcement",
  announcement_urgent: "Urgent",
  ticket_update: "Complaint",
  dues_reminder: "Dues reminder",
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
  skipped: "Skipped (opted out)",
  bounced: "Bounced",
};

/** What a failure code means, in plain language (never the provider's own message). */
export const DELIVERY_ERROR_LABELS: Record<string, string> = {
  MAIL_REJECTED: "The email provider refused this message",
  MAIL_UNAVAILABLE: "The email provider was unavailable",
  NO_ADDRESS: "No email address on file",
  OPTED_OUT: "Turned announcement emails off",
  REVOKED: "No longer a member",
};

export function deliveryErrorLabel(code: string | null): string {
  return (code && DELIVERY_ERROR_LABELS[code]) || "Unknown reason";
}
