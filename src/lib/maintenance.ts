/*
 * Maintenance words (spec maintenance): the value lists and their labels, shared by the
 * services, the forms and the tests. Pure: no server imports, so client components may use it.
 * `src/server/db/schema.ts` repeats the value lists for its check constraints;
 * `src/lib/maintenance.test.ts` pins the two together.
 */

export const TICKET_CATEGORIES = [
  "electrical",
  "plumbing",
  "furniture",
  "appliance",
  "internet",
  "cleaning",
  "pest_control",
  "security",
  "other",
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  electrical: "Electrical",
  plumbing: "Plumbing",
  furniture: "Furniture",
  appliance: "Appliance",
  internet: "Internet",
  cleaning: "Cleaning",
  pest_control: "Pest control",
  security: "Security",
  other: "Other",
};

/** Lowest first; the queue shows them in reverse (emergency first). */
export const TICKET_PRIORITIES = ["low", "normal", "high", "emergency"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  emergency: "Emergency",
};

export const TICKET_STATUSES = [
  "open",
  "assigned",
  "in_progress",
  "resolved",
  "closed",
  "reopened",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
  reopened: "Reopened",
};

/** The responsible team is the assignee's role at assignment (spec Decisions). */
export const TICKET_TEAMS = ["maintenance", "warden"] as const;
export type TicketTeam = (typeof TICKET_TEAMS)[number];
export const TICKET_TEAM_LABELS: Record<TicketTeam, string> = {
  maintenance: "Maintenance",
  warden: "Warden",
};

export const TICKET_EVENT_TYPES = [
  "created",
  "assigned",
  "started",
  "resolved",
  "closed",
  "reopened",
  "priority_changed",
  "emergency_routed",
] as const;
export type TicketEventType = (typeof TICKET_EVENT_TYPES)[number];
export const TICKET_EVENT_LABELS: Record<TicketEventType, string> = {
  created: "Raised",
  assigned: "Assigned",
  started: "Work started",
  resolved: "Resolved",
  closed: "Closed",
  reopened: "Reopened",
  priority_changed: "Priority changed",
  emergency_routed: "Emergency alert sent",
};

/** Why a ticket is closed without a resolution (spec F12.1 transitions). */
export const CLOSE_REASONS = ["duplicate", "not_reproducible", "withdrawn"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];
export const CLOSE_REASON_LABELS: Record<CloseReason, string> = {
  duplicate: "Duplicate of another ticket",
  not_reproducible: "Could not be reproduced",
  withdrawn: "Withdrawn by the resident",
};

export const TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  open: "Open",
  done: "Done",
  cancelled: "Cancelled",
};

/** Image types a ticket photo may have (spec: JPEG, PNG and WebP only). */
export const PHOTO_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** How long ago, in the largest whole unit: "just now", "5 min", "3 h", "2 d". */
export function ageLabel(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}
