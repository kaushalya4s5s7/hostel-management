import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { roleAllows } from "../identity/permissions";
import type { OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { scheduledAnnouncements } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import type { JobHandler } from "../jobs/registry";
import { publishAnnouncementSchema, publishInTx } from "./announcements";
import { loadAudienceProperties } from "./audience";
import { clockOf, idField, jobMaxAttempts, notFound, pageSizeOf, UUID } from "./common";
import type { CommunicationsDeps } from "./common";
import { organisationStatus } from "./org-status";

/*
 * Scheduled announcements (spec F13.1 with `publishAt`): a row in `scheduled_announcements`, a job
 * at the time, and part 1's publish core when it runs. The audience is resolved then, and the
 * scheduler's authority is checked again.
 */

export const PUBLISH_SCHEDULED_JOB = "communications.publish_scheduled";
/** The fixed lead: an announcement can't be scheduled sooner than this. */
export const MIN_LEAD_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

export const scheduleAnnouncementSchema = publishAnnouncementSchema.extend({
  publishAt: z.iso
    .datetime({ offset: true, error: "Pick a date and time." })
    .transform((value) => new Date(value)),
});

export interface ScheduledAnnouncementResult {
  scheduledAnnouncementId: string;
  /** False when a retry with the same key returned the first one. */
  created: boolean;
}

const limitsOf = (deps: CommunicationsDeps) => ({
  perDay: deps.limits?.ANNOUNCEMENTS_PER_DAY ?? env().ANNOUNCEMENTS_PER_DAY,
  maxDays:
    deps.limits?.ANNOUNCEMENT_SCHEDULE_MAX_DAYS ??
    (deps.limits ? 30 : env().ANNOUNCEMENT_SCHEDULE_MAX_DAYS),
});

function publishAtError(message: string): AppError {
  return new AppError("VALIDATION_FAILED", message, { publishAt: [message] });
}

/**
 * `scheduleAnnouncement` (`announcement.publish`, ADR-008 idempotent): validates like a publish,
 * with `publishAt` between 5 minutes and `ANNOUNCEMENT_SCHEDULE_MAX_DAYS` days ahead. It counts
 * toward `ANNOUNCEMENTS_PER_DAY` with the published ones while it waits. Nobody's inbox changes
 * before `publishAt`.
 */
export async function scheduleAnnouncement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof scheduleAnnouncementSchema>,
  deps: CommunicationsDeps = {},
): Promise<ScheduledAnnouncementResult> {
  const input = scheduleAnnouncementSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  const now = clockOf(deps).now();
  const limits = limitsOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`announce:${ctx.orgId}`}, 0))`,
      );
      const [existing] = await tx
        .select({ id: scheduledAnnouncements.id })
        .from(scheduledAnnouncements)
        .where(
          and(
            eq(scheduledAnnouncements.orgId, ctx.orgId),
            eq(scheduledAnnouncements.idempotencyKey, input.idempotencyKey),
          ),
        );
      if (existing) return { scheduledAnnouncementId: existing.id, created: false };

      const lead = input.publishAt.getTime() - now.getTime();
      if (lead < MIN_LEAD_MS) throw publishAtError("Choose a time at least 5 minutes from now.");
      if (lead > limits.maxDays * DAY_MS) {
        throw publishAtError(`Choose a time within the next ${limits.maxDays} days.`);
      }
      await loadAudienceProperties(tx, ctx, input.propertyIds);

      const since = new Date(now.getTime() - DAY_MS);
      const { rows: recent } = await tx.execute<{ n: number }>(
        sql`select ((select count(*) from announcements
                      where org_id = ${ctx.orgId}::uuid and created_at > ${since}::timestamptz)
                  + (select count(*) from scheduled_announcements
                      where org_id = ${ctx.orgId}::uuid and status = 'scheduled'))::int as n`,
      );
      if ((recent[0]?.n ?? 0) >= limits.perDay) {
        throw new AppError(
          "RATE_LIMITED",
          `You can publish or schedule at most ${limits.perDay} announcements in 24 hours. Try again later.`,
        );
      }

      const [row] = await tx
        .insert(scheduledAnnouncements)
        .values({
          orgId: ctx.orgId,
          propertyIds: input.propertyIds,
          audienceRoles: input.roles,
          title: input.title,
          body: input.body,
          urgent: input.urgent,
          publishAt: input.publishAt,
          createdByUserId: ctx.userId,
          createdByRole: ctx.role,
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: scheduledAnnouncements.id });
      const id = row!.id;
      await enqueue(tx, {
        orgId: ctx.orgId,
        type: PUBLISH_SCHEDULED_JOB,
        payload: { scheduledAnnouncementId: id },
        dedupKey: `scheduled_announcement:${id}`,
        runAfter: input.publishAt,
        maxAttempts: jobMaxAttempts(deps),
      });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "announcement.scheduled",
        entity: { type: "scheduled_announcement", id },
        // Ids, roles and times only: never the title or the body (N6).
        after: {
          propertyIds: input.propertyIds,
          roles: input.roles,
          urgent: input.urgent,
          publishAt: input.publishAt.toISOString(),
        },
      });
      return { scheduledAnnouncementId: id, created: true };
    },
    deps.database ?? db(),
  );
}

/** Scheduled announcements the viewer may see: every property of it inside their scope. */
function visibleTo(ctx: AuthzCtx, alias = "s"): SQL {
  if (ctx.propertyScope === "all") return sql`true`;
  if (ctx.propertyScope.length === 0) return sql`false`;
  const scope = sql.join(
    ctx.propertyScope.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`${sql.raw(alias)}.property_ids <@ array[${scope}]::uuid[]`;
}

export const cancelScheduledAnnouncementSchema = z.strictObject({
  scheduledAnnouncementId: idField,
});

/**
 * `cancelScheduledAnnouncement` (`announcement.publish`, scoped like the viewer): `scheduled`
 * becomes `cancelled` with one audit row; cancelling a cancelled one changes nothing; a
 * `published` or `failed` one is `INVALID_TRANSITION`.
 */
export async function cancelScheduledAnnouncement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof cancelScheduledAnnouncementSchema>,
  deps: CommunicationsDeps = {},
): Promise<{ cancelled: boolean }> {
  const { scheduledAnnouncementId: id } = cancelScheduledAnnouncementSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if (!UUID.test(id)) throw notFound();
      const { rows } = await tx.execute<{ status: string }>(sql`
        select s.status from scheduled_announcements s
         where s.id = ${id}::uuid and s.org_id = ${ctx.orgId}::uuid and ${visibleTo(ctx)}
         for update`);
      const row = rows[0];
      if (!row) throw notFound();
      if (row.status === "cancelled") return { cancelled: false };
      if (row.status !== "scheduled") {
        throw new AppError(
          "INVALID_TRANSITION",
          "This announcement was already sent or can't be cancelled.",
        );
      }
      await tx.execute(sql`
        update scheduled_announcements
           set status = 'cancelled', cancelled_by_user_id = ${ctx.userId},
               cancelled_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
         where id = ${id}::uuid and org_id = ${ctx.orgId}::uuid`);
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "announcement.schedule_cancelled",
        entity: { type: "scheduled_announcement", id },
        after: { scheduledAnnouncementId: id },
      });
      return { cancelled: true };
    },
    deps.database ?? db(),
  );
}

export const listScheduledAnnouncementsSchema = z.strictObject({
  page: z.number().int().min(1).max(100000).optional(),
});

export interface ScheduledAnnouncementRow {
  id: string;
  title: string;
  urgent: boolean;
  roles: OrgRole[];
  properties: { id: string; name: string }[];
  publishAt: Date;
  status: "scheduled" | "published" | "cancelled" | "failed";
  failureCode: string | null;
  announcementId: string | null;
}

export interface ScheduledAnnouncementPage {
  scheduled: ScheduledAnnouncementRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** The Scheduled list (`announcement.view`): waiting ones first, then by time, newest first. */
export async function listScheduledAnnouncements(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listScheduledAnnouncementsSchema> = {},
  deps: CommunicationsDeps = {},
): Promise<ScheduledAnnouncementPage> {
  const { page = 1 } = listScheduledAnnouncementsSchema.parse(rawInput);
  authorize(ctx, "announcement.view");
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows: totals } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from scheduled_announcements s
             where s.org_id = ${ctx.orgId}::uuid and ${visibleTo(ctx)}`,
      );
      const { rows } = await tx.execute<
        Omit<ScheduledAnnouncementRow, "publishAt"> & { publishAt: Date | string }
      >(sql`
        select s.id, s.title, s.urgent, s.audience_roles as roles, s.publish_at as "publishAt",
               s.status, s.failure_code as "failureCode", s.announcement_id as "announcementId",
               (select coalesce(json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name), '[]'::json)
                  from properties p
                 where p.org_id = s.org_id and p.id = any(s.property_ids)) as properties
          from scheduled_announcements s
         where s.org_id = ${ctx.orgId}::uuid and ${visibleTo(ctx)}
         order by (s.status = 'scheduled') desc, s.publish_at desc, s.id
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      return {
        scheduled: rows.map((row) => ({ ...row, publishAt: new Date(row.publishAt) })),
        page,
        pageSize,
        total: totals[0]?.n ?? 0,
      };
    },
    deps.database ?? db(),
  );
}

/* ---------- the job ---------- */

type Failure =
  | "ORG_CLOSED"
  | "ORG_READ_ONLY"
  | "PUBLISHER_NOT_ALLOWED"
  | "PROPERTY_ARCHIVED"
  | "AUDIENCE_EMPTY"
  | "AUDIENCE_TOO_LARGE";

async function fail(
  tx: Transaction,
  orgId: string,
  id: string,
  code: Failure,
  jobId: string,
  now: Date,
): Promise<void> {
  await tx.execute(sql`
    update scheduled_announcements
       set status = 'failed', failure_code = ${code}, updated_at = ${now}::timestamptz
     where id = ${id}::uuid and org_id = ${orgId}::uuid`);
  await recordAudit(tx, {
    orgId,
    actor: null,
    action: "announcement.schedule_failed",
    entity: { type: "scheduled_announcement", id },
    requestId: jobId,
    after: { failureCode: code },
  });
}

/**
 * The job `communications.publish_scheduled` (payload `{scheduledAnnouncementId}`): at the time,
 * locks the row and, if it is still `scheduled`, re-checks in order the organisation's status,
 * the scheduler's membership and scope, the properties and the audience; a refusal marks the row
 * `failed` with its code (one audit row). Otherwise it publishes through the publish core with
 * the scheduler as publisher and the row's id as idempotency key.
 */
export const handlePublishScheduled: JobHandler = async (tx, job, context) => {
  const id = String(job.payload.scheduledAnnouncementId ?? "");
  if (!UUID.test(id)) return { done: true };
  const orgId = job.orgId;
  const { rows } = await tx.execute<{
    status: string;
    propertyIds: string[];
    roles: OrgRole[];
    title: string;
    body: string;
    urgent: boolean;
    createdBy: string;
  }>(sql`
    select status, property_ids as "propertyIds", audience_roles as roles, title, body, urgent,
           created_by_user_id as "createdBy"
      from scheduled_announcements where id = ${id}::uuid and org_id = ${orgId}::uuid for update`);
  const row = rows[0];
  if (!row || row.status !== "scheduled") return { done: true };

  const now = context.clock.now();
  const limits = context.services.limits;
  const status = await organisationStatus(tx, orgId, now, limits?.GRACE_DAYS ?? env().GRACE_DAYS);
  if (status === "closed") return refuse(tx, orgId, id, "ORG_CLOSED", job.id, now);
  if (status === "read_only") return refuse(tx, orgId, id, "ORG_READ_ONLY", job.id, now);

  const { rows: members } = await tx.execute<{
    role: OrgRole;
    allProperties: boolean;
    covered: number;
  }>(sql`
    select m.role, m.all_properties as "allProperties",
           (select count(*)::int from membership_properties mp
             where mp.org_id = m.org_id and mp.membership_id = m.id
               and mp.property_id = any(${sql.raw("array[")}${sql.join(
                 row.propertyIds.map((p) => sql`${p}::uuid`),
                 sql`, `,
               )}${sql.raw("]")})) as covered
      from memberships m
     where m.org_id = ${orgId}::uuid and m.user_id = ${row.createdBy} and m.status = 'active'`);
  const member = members[0];
  if (
    !member ||
    !roleAllows(member.role, "announcement.publish") ||
    !(member.allProperties || member.covered === new Set(row.propertyIds).size)
  ) {
    return refuse(tx, orgId, id, "PUBLISHER_NOT_ALLOWED", job.id, now);
  }

  const { rows: archived } = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from properties
     where org_id = ${orgId}::uuid and status = 'archived'
       and id in (${sql.join(
         row.propertyIds.map((p) => sql`${p}::uuid`),
         sql`, `,
       )})`);
  if ((archived[0]?.n ?? 0) > 0) return refuse(tx, orgId, id, "PROPERTY_ARCHIVED", job.id, now);

  let announcementId: string;
  try {
    const published = await publishInTx(tx, {
      orgId,
      publisher: { userId: row.createdBy, role: member.role },
      input: {
        propertyIds: row.propertyIds,
        roles: row.roles,
        title: row.title,
        body: row.body,
        urgent: row.urgent,
        idempotencyKey: id,
      },
      now,
      maxRecipients: limits?.ANNOUNCEMENT_MAX_RECIPIENTS ?? env().ANNOUNCEMENT_MAX_RECIPIENTS,
      jobAttempts: limits?.JOB_MAX_ATTEMPTS ?? env().JOB_MAX_ATTEMPTS,
      requestId: job.id,
      auditExtra: { scheduledAnnouncementId: id },
    });
    announcementId = published.announcementId;
  } catch (error) {
    // Both are thrown before anything is written, so the transaction is still clean.
    if (
      error instanceof AppError &&
      (error.code === "AUDIENCE_EMPTY" || error.code === "AUDIENCE_TOO_LARGE")
    ) {
      return refuse(tx, orgId, id, error.code, job.id, now);
    }
    throw error;
  }
  await tx.execute(sql`
    update scheduled_announcements
       set status = 'published', announcement_id = ${announcementId}::uuid,
           updated_at = ${now}::timestamptz
     where id = ${id}::uuid and org_id = ${orgId}::uuid`);
  return { done: true };
};

async function refuse(
  tx: Transaction,
  orgId: string,
  id: string,
  code: Failure,
  jobId: string,
  now: Date,
): Promise<{ done: true }> {
  await fail(tx, orgId, id, code, jobId, now);
  return { done: true };
}
