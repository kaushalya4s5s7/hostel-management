import "server-only";

/** What pages, actions and other server modules may use from communications (ARCHITECTURE.md). */
export {
  announcementIdSchema,
  getAnnouncement,
  listAnnouncements,
  listAnnouncementsSchema,
  publishAnnouncement,
  publishAnnouncementSchema,
  type AnnouncementDetail,
  type AnnouncementPage,
  type AnnouncementSummary,
  type PublishedAnnouncement,
} from "./announcements";
export {
  audienceSchema,
  previewAudience,
  previewAudienceSchema,
  type AudiencePreview,
} from "./audience";
export {
  listPreferences,
  setNotificationPreference,
  setNotificationPreferenceSchema,
  type PreferenceChange,
  type PreferenceChannel,
  type PreferenceRow,
} from "./preferences";
export {
  getNotification,
  listInbox,
  listInboxSchema,
  markNotificationsRead,
  markNotificationsReadSchema,
  notificationIdSchema,
  unreadCount,
  type InboxCtx,
  type InboxItem,
  type InboxPage,
  type NotificationDetail,
} from "./inbox";
export {
  deliverySummary,
  listFailures,
  retryFailedEmails,
  retryFailedEmailsSchema,
  sendAnnouncementEmails,
  sendAnnouncementEmailsSchema,
  type DeliverySummary,
  type FailurePage,
  type FailureRow,
  type SendResult,
} from "./deliveries";
export { notify, type NotifyInput } from "./notify";
// communications part 2
export {
  listReminderFailures,
  listReminderFailuresSchema,
  reminderLog,
  reminderLogSchema,
  retryReminderEmails,
  retryReminderEmailsSchema,
  type ReminderFailurePage,
  type ReminderFailureRow,
  type ReminderLog,
  type ReminderStageRow,
} from "./reminder-log";
export {
  cancelScheduledAnnouncement,
  cancelScheduledAnnouncementSchema,
  listScheduledAnnouncements,
  listScheduledAnnouncementsSchema,
  scheduleAnnouncement,
  scheduleAnnouncementSchema,
  type ScheduledAnnouncementPage,
  type ScheduledAnnouncementRow,
  type ScheduledAnnouncementResult,
} from "./scheduled";
