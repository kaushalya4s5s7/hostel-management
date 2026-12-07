import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_TITLE_MAX } from "@/lib/notifications";
import type { OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { announcementProperties, announcements } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { audienceSchema, audienceSql, countAudience, loadAudienceProperties } from "./audience";
import {
  clockOf,
  idempotencyKeyField,
  idField,
  notFound,
  pageSizeOf,
  UUID,
  type CommunicationsDeps,
} from "./common";

/*
 * Announcements (spec F13.1): publish, list and detail. A published announcement is never
 * edited or deleted (the database refuses it). The publish writes the announcement, its
 * properties, one notification per recipient (and, from communications-02, one email delivery
 * per recipient) and one audit row in one transaction; nothing is sent inside it.
 */

export const publishAnnouncementSchema = audienceSchema.extend({
  title: z
    .string({ error: "Enter a title." })
    .trim()
    .min(1, "Enter a title.")
    .max(ANNOUNCEMENT_TITLE_MAX, `Use at most ${ANNOUNCEMENT_TITLE_MAX} characters.`),
  body: z
    .string({ error: "Write the announcement." })
    .trim()
    .min(1, "Write the announcement.")
    .max(ANNOUNCEMENT_BODY_MAX, `Use at most ${ANNOUNCEMENT_BODY_MAX} characters.`),
  urgent: z.boolean().default(false),
  idempotencyKey: idempotencyKeyField,
});

export interface PublishedAnnouncement {
  announcementId: string;
  /** Distinct users who received it in-app. */
  recipientCount: number;
  staffCount: number;
  residentCount: number;
  /** False when a retry with the same key returned the first announcement. */
  created: boolean;
}

/** A seam for tests: runs inside the publish transaction after every write. */
export interface PublishHooks {
  afterWrite?: (tx: Transaction) => Promise<void>;
}

type AnnouncementRow = typeof announcements.$inferSelect;

function limitsOf(deps: CommunicationsDeps) {
  return {
    maxRecipients: deps.limits?.ANNOUNCEMENT_MAX_RECIPIENTS ?? env().ANNOUNCEMENT_MAX_RECIPIENTS,
    perDay: deps.limits?.ANNOUNCEMENTS_PER_DAY ?? env().ANNOUNCEMENTS_PER_DAY,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `publishAnnouncement` (`announcement.publish`, ADR-008 idempotent). Errors: `VALIDATION_FAILED`,
 * `NOT_FOUND` (a property outside the caller's scope or of another organisation),
 * `AUDIENCE_EMPTY`, `AUDIENCE_TOO_LARGE`, `RATE_LIMITED`, `FORBIDDEN`, `ORG_READ_ONLY`.
 * Publishes in one organisation are serialised by an advisory lock, so the daily limit and the
 * idempotency lookup are exact.
 */
export async function publishAnnouncement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof publishAnnouncementSchema>,
  deps: CommunicationsDeps & PublishHooks = {},
): Promise<PublishedAnnouncement> {
  const input = publishAnnouncementSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  const clock = clockOf(deps);
  const limits = limitsOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`announce:${ctx.orgId}`}, 0))`,
      );

      const [existing] = await tx
        .select()
        .from(announcements)
        .where(
          sql`${announcements.orgId} = ${ctx.orgId} and ${announcements.idempotencyKey} = ${input.idempotencyKey}`,
        );
      if (existing) {
        return {
          announcementId: existing.id,
          recipientCount: existing.recipientCount,
          staffCount: existing.staffCount,
          residentCount: existing.residentCount,
          created: false,
        };
      }

      await loadAudienceProperties(tx, ctx, input.propertyIds);

      const now = clock.now();
      const since = new Date(now.getTime() - DAY_MS);
      const { rows: recent } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from announcements
             where org_id = ${ctx.orgId}::uuid and created_at > ${since}::timestamptz`,
      );
      if ((recent[0]?.n ?? 0) >= limits.perDay) {
        throw new AppError(
          "RATE_LIMITED",
          `You can publish at most ${limits.perDay} announcements in 24 hours. Try again later.`,
        );
      }

      const counts = await countAudience(tx, ctx.orgId, input);
      if (counts.total === 0) {
        throw new AppError("AUDIENCE_EMPTY", "Nobody matches these properties and roles yet.");
      }
      if (counts.total > limits.maxRecipients) {
        throw new AppError("AUDIENCE_TOO_LARGE", "Choose fewer properties or roles.");
      }

      const [created] = await tx
        .insert(announcements)
        .values({
          orgId: ctx.orgId,
          title: input.title,
          body: input.body,
          urgent: input.urgent,
          audienceRoles: input.roles,
          publishedByUserId: ctx.userId,
          publishedByRole: ctx.role,
          staffCount: counts.staff,
          residentCount: counts.residents,
          recipientCount: counts.total,
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
        })
        .returning({ id: announcements.id });
      const announcementId = created!.id;
      await tx.insert(announcementProperties).values(
        input.propertyIds.map((propertyId) => ({
          orgId: ctx.orgId,
          announcementId,
          propertyId,
        })),
      );

      // In-app delivery: one set-based insert for the whole audience.
      const kind = input.urgent ? "announcement_urgent" : "announcement";
      await tx.execute(sql`
        insert into notifications (org_id, user_id, kind, title, announcement_id, dedup_key, created_at)
        select ${ctx.orgId}::uuid, audience.user_id, ${kind}, ${input.title},
               ${announcementId}::uuid, ${`announcement:${announcementId}`}, ${now}::timestamptz
          from (${audienceSql(ctx.orgId, input.propertyIds, input.roles)}) audience
        on conflict (org_id, user_id, dedup_key) do nothing`);

      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "announcement.published",
        entity: { type: "announcement", id: announcementId },
        // Ids, roles and counts only: never the title or the body (N6).
        after: {
          propertyIds: input.propertyIds,
          roles: input.roles,
          urgent: input.urgent,
          staff: counts.staff,
          residents: counts.residents,
          recipients: counts.total,
        },
      });
      await deps.afterWrite?.(tx);
      return {
        announcementId,
        recipientCount: counts.total,
        staffCount: counts.staff,
        residentCount: counts.residents,
        created: true,
      };
    },
    deps.database ?? db(),
  );
}

/* ---------- reading ---------- */

export const listAnnouncementsSchema = z.strictObject({
  page: z.number().int().min(1).max(100000).optional(),
});

export const announcementIdSchema = z.strictObject({ announcementId: idField });

export interface AnnouncementSummary {
  id: string;
  title: string;
  urgent: boolean;
  roles: OrgRole[];
  properties: { id: string; name: string }[];
  publishedAt: Date;
  publishedBy: string;
  recipients: number;
  read: number;
  emailFailures: number;
}

export interface AnnouncementPage {
  announcements: AnnouncementSummary[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * A scoped viewer sees an announcement only when all its properties are in their scope: the
 * delivery log would show recipients outside it (spec F13.1).
 */
export function visibleTo(ctx: AuthzCtx, alias = "a"): SQL {
  if (ctx.propertyScope === "all") return sql`true`;
  const a = sql.raw(alias);
  if (ctx.propertyScope.length === 0) return sql`false`;
  const scope = sql.join(
    ctx.propertyScope.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`not exists (select 1 from announcement_properties ap
                          where ap.org_id = ${a}.org_id and ap.announcement_id = ${a}.id
                            and ap.property_id not in (${scope}))`;
}

const SUMMARY_COLUMNS = () => sql`
  a.id, a.title, a.urgent, a.audience_roles as roles, a.created_at as "publishedAt",
  u.name as "publishedBy", a.recipient_count as recipients,
  (select count(*)::int from notifications n
    where n.org_id = a.org_id and n.announcement_id = a.id and n.read_at is not null) as "read",
  (select coalesce(json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name), '[]'::json)
     from announcement_properties ap
     join properties p on p.id = ap.property_id and p.org_id = ap.org_id
    where ap.org_id = a.org_id and ap.announcement_id = a.id) as properties,
  ${emailFailuresSql()} as "emailFailures"`;

// Replaced by the delivery log in communications-02.
function emailFailuresSql(): SQL {
  return sql`0`;
}

type SummaryRow = Omit<AnnouncementSummary, "publishedAt"> & { publishedAt: Date | string };
const toSummary = (row: SummaryRow): AnnouncementSummary => ({
  ...row,
  publishedAt: new Date(row.publishedAt),
});

/** The announcements list (`announcement.view`), newest first, one page. */
export async function listAnnouncements(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listAnnouncementsSchema> = {},
  deps: CommunicationsDeps = {},
): Promise<AnnouncementPage> {
  const { page = 1 } = listAnnouncementsSchema.parse(rawInput);
  authorize(ctx, "announcement.view");
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows: totals } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from announcements a
             where a.org_id = ${ctx.orgId}::uuid and ${visibleTo(ctx)}`,
      );
      const { rows } = await tx.execute<SummaryRow>(
        sql`select ${SUMMARY_COLUMNS()}
              from announcements a
              join "user" u on u.id = a.published_by_user_id
             where a.org_id = ${ctx.orgId}::uuid and ${visibleTo(ctx)}
             order by a.created_at desc, a.id desc
             limit ${pageSize} offset ${(page - 1) * pageSize}`,
      );
      return {
        announcements: rows.map(toSummary),
        page,
        pageSize,
        total: totals[0]?.n ?? 0,
      };
    },
    deps.database ?? db(),
  );
}

export interface AnnouncementDetail extends AnnouncementSummary {
  body: string;
  staffCount: number;
  residentCount: number;
}

/**
 * Loads one announcement the caller may see inside the tenant transaction: another
 * organisation's, an unknown one and one with a property outside the viewer's scope are all
 * `NOT_FOUND` (RLS, `org_id` and the scope filter agree).
 */
export async function loadAnnouncement(
  tx: Transaction,
  ctx: AuthzCtx,
  permission: "announcement.view" | "announcement.publish",
  announcementId: string,
): Promise<AnnouncementRow> {
  authorize(ctx, permission);
  if (!UUID.test(announcementId)) throw notFound();
  const { rows } = await tx.execute<{ id: string }>(
    sql`select a.id from announcements a
         where a.id = ${announcementId}::uuid and a.org_id = ${ctx.orgId}::uuid
           and ${visibleTo(ctx)}`,
  );
  if (!rows[0]) throw notFound();
  const [row] = await tx.select().from(announcements).where(eq(announcements.id, announcementId));
  if (!row) throw notFound();
  return row;
}

/** One announcement with its audience and read count (`announcement.view`). */
export async function getAnnouncement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof announcementIdSchema>,
  deps: CommunicationsDeps = {},
): Promise<AnnouncementDetail> {
  const { announcementId } = announcementIdSchema.parse(rawInput);
  authorize(ctx, "announcement.view");
  return withTenant(
    ctx,
    async (tx) => {
      await loadAnnouncement(tx, ctx, "announcement.view", announcementId);
      const { rows } = await tx.execute<
        SummaryRow & { body: string; staffCount: number; residentCount: number }
      >(
        sql`select ${SUMMARY_COLUMNS()}, a.body, a.staff_count as "staffCount",
                   a.resident_count as "residentCount"
              from announcements a
              join "user" u on u.id = a.published_by_user_id
             where a.id = ${announcementId}::uuid and a.org_id = ${ctx.orgId}::uuid`,
      );
      const row = rows[0];
      if (!row) throw notFound();
      return {
        ...toSummary(row),
        body: row.body,
        staffCount: row.staffCount,
        residentCount: row.residentCount,
      };
    },
    deps.database ?? db(),
  );
}
