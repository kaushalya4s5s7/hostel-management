import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { NotificationKind } from "@/lib/notifications";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import {
  clockOf,
  idField,
  notFound,
  pageSizeOf,
  requireSelf,
  UUID,
  type CommunicationsDeps,
} from "./common";

/*
 * The inbox (spec F13.2): a user's own notifications in one organisation. "Self": any member
 * uses their own, no permission matrix row, and a read-only organisation doesn't stop it (it
 * changes only the user's own reading position). Read state is not audited (spec Decisions).
 */

/** What the inbox needs from the context: the organisation, the user, and the support marker. */
export type InboxCtx = Pick<AuthzCtx, "orgId" | "userId" | "support" | "portalAccess">;

export const listInboxSchema = z.strictObject({
  page: z.number().int().min(1).max(100000).optional(),
  unreadOnly: z.boolean().optional(),
  /** `announcements`: only announcement and urgent announcement notifications (A144). */
  filter: z.enum(["announcements"]).optional(),
});

export interface InboxItem {
  id: string;
  kind: NotificationKind;
  title: string;
  link: string | null;
  createdAt: Date;
  read: boolean;
}

export interface InboxPage {
  items: InboxItem[];
  page: number;
  pageSize: number;
  /** Notifications matching the filter (all of them, or the unread ones). */
  total: number;
  /** The user's unread notifications in this organisation, whatever the filter. */
  unread: number;
}

/** The user's notifications in this organisation, newest first; "Unread only" narrows them. */
export async function listInbox(
  ctx: InboxCtx,
  rawInput: z.input<typeof listInboxSchema> = {},
  deps: CommunicationsDeps = {},
): Promise<InboxPage> {
  const { page = 1, unreadOnly = false, filter: kindFilter } = listInboxSchema.parse(rawInput);
  requireSelf(ctx);
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const filter = sql`${unreadOnly ? sql`and n.read_at is null` : sql``} ${
        kindFilter === "announcements"
          ? sql`and n.kind in ('announcement', 'announcement_urgent')`
          : sql``
      }`;
      const { rows: totals } = await tx.execute<{ total: number; unread: number }>(
        sql`select count(*)::int as total,
                   (select count(*)::int from notifications u
                     where u.org_id = ${ctx.orgId}::uuid and u.user_id = ${ctx.userId}
                       and u.read_at is null) as unread
              from notifications n
             where n.org_id = ${ctx.orgId}::uuid and n.user_id = ${ctx.userId} ${filter}`,
      );
      const { rows } = await tx.execute<{
        id: string;
        kind: NotificationKind;
        title: string;
        link: string | null;
        createdAt: Date | string;
        read: boolean;
      }>(
        sql`select n.id, n.kind, n.title, n.link, n.created_at as "createdAt",
                   (n.read_at is not null) as "read"
              from notifications n
             where n.org_id = ${ctx.orgId}::uuid and n.user_id = ${ctx.userId} ${filter}
             order by n.created_at desc, n.id desc
             limit ${pageSize} offset ${(page - 1) * pageSize}`,
      );
      return {
        items: rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })),
        page,
        pageSize,
        total: totals[0]?.total ?? 0,
        unread: totals[0]?.unread ?? 0,
      };
    },
    deps.database ?? db(),
  );
}

export const UNREAD_CAP = 100;

/**
 * The user's unread count in this organisation, capped at 100 (the shell shows "99+"): a live,
 * indexed count per page view (TD90). A support operator has no inbox: zero.
 */
export async function unreadCount(ctx: InboxCtx, deps: CommunicationsDeps = {}): Promise<number> {
  if (ctx.support) return 0;
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from (
              select 1 from notifications n
               where n.org_id = ${ctx.orgId}::uuid and n.user_id = ${ctx.userId}
                 and n.read_at is null
               limit ${UNREAD_CAP}) capped`,
      );
      return rows[0]?.n ?? 0;
    },
    deps.database ?? db(),
  );
}

export const notificationIdSchema = z.strictObject({ notificationId: idField });

export interface NotificationDetail {
  id: string;
  kind: NotificationKind;
  title: string;
  /** An announcement's text comes from the announcement; null for the fixed-sentence kinds. */
  body: string | null;
  link: string | null;
  createdAt: Date;
  announcementId: string | null;
}

/**
 * Opens one of the caller's notifications and marks it read (keeping the first `read_at`).
 * Another user's or organisation's id is `NOT_FOUND`.
 */
export async function getNotification(
  ctx: InboxCtx,
  rawInput: z.input<typeof notificationIdSchema>,
  deps: CommunicationsDeps = {},
): Promise<NotificationDetail> {
  const { notificationId } = notificationIdSchema.parse(rawInput);
  requireSelf(ctx);
  if (!UUID.test(notificationId)) throw notFound();
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        kind: NotificationKind;
        title: string;
        body: string | null;
        link: string | null;
        createdAt: Date | string;
        announcementId: string | null;
      }>(
        sql`select n.id, n.kind, n.title, coalesce(n.body, a.body) as body, n.link,
                   n.created_at as "createdAt", n.announcement_id as "announcementId"
              from notifications n
              left join announcements a on a.id = n.announcement_id and a.org_id = n.org_id
             where n.id = ${notificationId}::uuid and n.org_id = ${ctx.orgId}::uuid
               and n.user_id = ${ctx.userId}`,
      );
      const row = rows[0];
      if (!row) throw notFound();
      await tx.execute(
        sql`update notifications set read_at = ${now}::timestamptz
             where id = ${notificationId}::uuid and org_id = ${ctx.orgId}::uuid
               and user_id = ${ctx.userId} and read_at is null`,
      );
      return { ...row, createdAt: new Date(row.createdAt) };
    },
    deps.database ?? db(),
  );
}

export const markNotificationsReadSchema = z.union([
  z.strictObject({
    ids: z
      .array(idField, { error: "Choose the notifications to mark read." })
      .min(1, "Choose the notifications to mark read.")
      .max(100, "Mark at most 100 at a time."),
  }),
  z.strictObject({ all: z.literal(true) }),
]);

/**
 * `markNotificationsRead` (self): by `ids` (1 to 100) or `all: true`. Only the caller's own
 * notifications of this organisation are touched; an id that isn't theirs is `NOT_FOUND` and
 * nothing changes. Marking a read one again keeps its first `read_at`. Returns how many changed.
 */
export async function markNotificationsRead(
  ctx: InboxCtx,
  rawInput: z.input<typeof markNotificationsReadSchema>,
  deps: CommunicationsDeps = {},
): Promise<{ marked: number }> {
  const input = markNotificationsReadSchema.parse(rawInput);
  requireSelf(ctx);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if ("all" in input) {
        const result = await tx.execute(
          sql`update notifications set read_at = ${now}::timestamptz
               where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId} and read_at is null`,
        );
        return { marked: result.rowCount ?? 0 };
      }
      const ids = [...new Set(input.ids)];
      if (!ids.every((id) => UUID.test(id))) throw notFound();
      const list = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const { rows } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from notifications
             where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId} and id in (${list})`,
      );
      if ((rows[0]?.n ?? 0) !== ids.length) throw notFound();
      const result = await tx.execute(
        sql`update notifications set read_at = ${now}::timestamptz
             where org_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId}
               and id in (${list}) and read_at is null`,
      );
      return { marked: result.rowCount ?? 0 };
    },
    deps.database ?? db(),
  );
}
