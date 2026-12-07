import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_TITLE_MAX } from "@/lib/notifications";
import type { OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { announcementProperties, announcements } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { queueAnnouncementEmails } from "./queue";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { loadAnnouncement, visibleTo } from "./access";
import { audienceSchema, loadAudienceProperties } from "./audience";
import { audienceSql, countAudience } from "./audience-sql";
import {
  clockOf,
  EMAIL_DISPATCH_JOB,
  idempotencyKeyField,
  idField,
  jobMaxAttempts,
  notFound,
  pageSizeOf,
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
        // Published in the last 24 hours plus scheduled ones still waiting (they hold a slot).
        sql`select ((select count(*) from announcements
                      where org_id = ${ctx.orgId}::uuid and created_at > ${since}::timestamptz)
                  + (select count(*) from scheduled_announcements
                      where org_id = ${ctx.orgId}::uuid and status = 'scheduled'))::int as n`,
      );
      if ((recent[0]?.n ?? 0) >= limits.perDay) {
        throw new AppError(
          "RATE_LIMITED",
          `You can publish at most ${limits.perDay} announcements in 24 hours. Try again later.`,
        );
      }

      const published = await publishInTx(tx, {
        orgId: ctx.orgId,
        publisher: { userId: ctx.userId, role: ctx.role },
        input,
        now,
        maxRecipients: limits.maxRecipients,
        jobAttempts: jobMaxAttempts(deps),
      });
      await deps.afterWrite?.(tx);
      return published;
    },
    deps.database ?? db(),
  );
}

export interface PublishCoreInput {
  orgId: string;
  publisher: { userId: string; role: OrgRole };
  input: {
    propertyIds: string[];
    roles: OrgRole[];
    title: string;
    body: string;
    urgent: boolean;
    idempotencyKey: string;
  };
  now: Date;
  maxRecipients: number;
  jobAttempts: number;
  /** A job's correlation id for the audit row (default: the current request's id). */
  requestId?: string;
  /** More fields for the audit row's `after` (ids only). */
  auditExtra?: Record<string, string>;
}

/**
 * The part of a publish after authorisation, the idempotency lookup and the daily limit
 * (spec "publish core"): checks the audience, writes the announcement, its properties, one
 * notification and one email delivery per recipient, the dispatch job and the audit row, in the
 * caller's transaction. A scheduled publish calls it with the scheduler as publisher. Throws
 * `AUDIENCE_EMPTY` / `AUDIENCE_TOO_LARGE` before writing anything.
 */
export async function publishInTx(
  tx: Transaction,
  o: PublishCoreInput,
): Promise<PublishedAnnouncement> {
  const counts = await countAudience(tx, o.orgId, o.input);
  if (counts.total === 0) {
    throw new AppError("AUDIENCE_EMPTY", "Nobody matches these properties and roles yet.");
  }
  if (counts.total > o.maxRecipients) {
    throw new AppError("AUDIENCE_TOO_LARGE", "Choose fewer properties or roles.");
  }

  const [created] = await tx
    .insert(announcements)
    .values({
      orgId: o.orgId,
      title: o.input.title,
      body: o.input.body,
      urgent: o.input.urgent,
      audienceRoles: o.input.roles,
      publishedByUserId: o.publisher.userId,
      publishedByRole: o.publisher.role,
      staffCount: counts.staff,
      residentCount: counts.residents,
      recipientCount: counts.total,
      idempotencyKey: o.input.idempotencyKey,
      createdAt: o.now,
    })
    .returning({ id: announcements.id });
  const announcementId = created!.id;
  await tx.insert(announcementProperties).values(
    o.input.propertyIds.map((propertyId) => ({
      orgId: o.orgId,
      announcementId,
      propertyId,
    })),
  );

  // In-app delivery: one set-based insert for the whole audience.
  const kind = o.input.urgent ? "announcement_urgent" : "announcement";
  await tx.execute(sql`
    insert into notifications (org_id, user_id, kind, title, announcement_id, dedup_key, created_at)
    select ${o.orgId}::uuid, audience.user_id, ${kind}, ${o.input.title},
           ${announcementId}::uuid, ${`announcement:${announcementId}`}, ${o.now}::timestamptz
      from (${audienceSql(o.orgId, o.input.propertyIds, o.input.roles)}) audience
    on conflict (org_id, user_id, dedup_key) do nothing`);

  // Email delivery: one row per recipient, in the same transaction; nothing is sent here.
  const emails = await queueAnnouncementEmails(tx, {
    orgId: o.orgId,
    announcementId,
    urgent: o.input.urgent,
    propertyIds: o.input.propertyIds,
    roles: o.input.roles,
    now: o.now,
  });
  // The outbox (part 2): a job sends the email without anyone keeping the page open.
  await enqueue(tx, {
    orgId: o.orgId,
    type: EMAIL_DISPATCH_JOB,
    dedupKey: `email_dispatch:announcement:${announcementId}`,
    maxAttempts: o.jobAttempts,
  });

  await recordAudit(tx, {
    orgId: o.orgId,
    actor: { userId: o.publisher.userId, role: o.publisher.role },
    action: "announcement.published",
    requestId: o.requestId,
    entity: { type: "announcement", id: announcementId },
    // Ids, roles and counts only: never the title or the body (N6).
    after: {
      propertyIds: o.input.propertyIds,
      roles: o.input.roles,
      urgent: o.input.urgent,
      staff: counts.staff,
      residents: counts.residents,
      recipients: counts.total,
      // Not named `email…`: the audit redactor hides such keys.
      deliveriesQueued: emails.queued,
      deliveriesSkipped: emails.skipped,
      ...o.auditExtra,
    },
  });
  return {
    announcementId,
    recipientCount: counts.total,
    staffCount: counts.staff,
    residentCount: counts.residents,
    created: true,
  };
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

function emailFailuresSql(): SQL {
  return sql`(select count(*)::int from email_deliveries e
               where e.org_id = a.org_id and e.source_type = 'announcement'
                 and e.source_id = a.id and e.status = 'failed')`;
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
