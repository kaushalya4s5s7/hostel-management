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
