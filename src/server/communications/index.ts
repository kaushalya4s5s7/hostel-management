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
export { audienceSchema, previewAudience, type AudiencePreview } from "./audience";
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
