import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { announcementMail, deliverMail, type MailMessage } from "../mail";
import { loadAnnouncement } from "./access";
import { audienceSql } from "./audience";
import { clockOf, idField, pageSizeOf, type CommunicationsDeps } from "./common";

/*
 * The email channel and the delivery log (spec F13.2). Publishing queues one row per recipient
 * in its own transaction (`queueAnnouncementEmails`); `sendAnnouncementEmails` claims a small
 * batch with a lease and `FOR UPDATE SKIP LOCKED`, commits, sends paced, then records each
 * outcome. Nothing is sent inside a transaction (invariant 9). The claim is written to be reused
 * by part 2's outbox job (KD90: until then a publisher's page drains the queue).
 */

const LEASE_MS = 60_000;

function limitsOf(deps: CommunicationsDeps) {
  return {
    batch: deps.limits?.ANNOUNCEMENT_EMAIL_BATCH ?? env().ANNOUNCEMENT_EMAIL_BATCH,
    perSecond: deps.limits?.MAIL_MAX_PER_SECOND ?? env().MAIL_MAX_PER_SECOND,
    maxAttempts: deps.limits?.MAIL_MAX_ATTEMPTS ?? env().MAIL_MAX_ATTEMPTS,
  };
}

/**
 * Whether the user wants this kind of email, as SQL over `user_id` (the seam of ticket 03:
 * always true until preferences exist).
 */
export function wantsEmailSql(): SQL {
  return sql`true`;
}

export interface QueuedEmails {
  queued: number;
  skipped: number;
}

/**
 * Queues one email delivery per recipient of an announcement, in the publish transaction: set
 * based, `queued` or `skipped` (`OPTED_OUT`), with a masked address (`r•••@domain`) and the dedup
 * key `announcement:<id>:<userId>:email`. The full address is looked up when the mail is sent.
 */
export async function queueAnnouncementEmails(
  tx: Transaction,
  input: {
    orgId: string;
    announcementId: string;
    urgent: boolean;
    propertyIds: readonly string[];
    roles: Parameters<typeof audienceSql>[2];
    now: Date;
  },
): Promise<QueuedEmails> {
  const kind = input.urgent ? "announcement_urgent" : "announcement";
  const wants = wantsEmailSql();
  const { rows } = await tx.execute<{ queued: number; skipped: number }>(sql`
    with inserted as (
      insert into email_deliveries
        (org_id, source_type, source_id, user_id, to_masked, kind, status, error_code, dedup_key,
         created_at, updated_at)
      select ${input.orgId}::uuid, 'announcement', ${input.announcementId}::uuid, a.user_id,
             left(u.email, 1) || '•••@' || split_part(u.email, '@', 2), ${kind},
             case when ${wants} then 'queued' else 'skipped' end,
             case when ${wants} then null else 'OPTED_OUT' end,
             'announcement:' || ${input.announcementId} || ':' || a.user_id || ':email',
             ${input.now}::timestamptz, ${input.now}::timestamptz
        from (${audienceSql(input.orgId, input.propertyIds, input.roles)}) a
        join "user" u on u.id = a.user_id
      on conflict (org_id, dedup_key) do nothing
      returning status)
    select count(*) filter (where status = 'queued')::int as queued,
           count(*) filter (where status = 'skipped')::int as skipped
      from inserted`);
  return { queued: rows[0]?.queued ?? 0, skipped: rows[0]?.skipped ?? 0 };
}

export interface ClaimedDelivery {
  id: string;
  userId: string;
  kind: "announcement" | "announcement_urgent" | "dues_reminder";
  sourceId: string;
  attempts: number;
}

/**
 * Claims up to `limit` deliveries of an organisation: `queued`, or `sending` with an expired
 * lease. `FOR UPDATE SKIP LOCKED` makes two concurrent callers take disjoint rows; the winner
 * sets `sending`, `attempts + 1` and a 60 s lease. Reusable by part 2's outbox job.
 */
export async function claimDeliveries(
  tx: Transaction,
  input: {
    orgId: string;
    sourceType: "announcement" | "invoice";
    sourceId?: string;
    limit: number;
    now: Date;
  },
): Promise<ClaimedDelivery[]> {
  const lease = new Date(input.now.getTime() + LEASE_MS);
  const { rows } = await tx.execute<{
    id: string;
    userId: string;
    kind: ClaimedDelivery["kind"];
    sourceId: string;
    attempts: number;
  }>(sql`
    with picked as (
      select id from email_deliveries
       where org_id = ${input.orgId}::uuid and source_type = ${input.sourceType}
         and (${input.sourceId ?? null}::uuid is null or source_id = ${input.sourceId ?? null}::uuid)
         and (status = 'queued' or (status = 'sending' and locked_until < ${input.now}::timestamptz))
       order by created_at, id
       limit ${input.limit}
       for update skip locked)
    update email_deliveries d
       set status = 'sending', attempts = d.attempts + 1,
           locked_until = ${lease}::timestamptz, last_attempt_at = ${input.now}::timestamptz,
           updated_at = ${input.now}::timestamptz
      from picked
     where d.id = picked.id
    returning d.id, d.user_id as "userId", d.kind, d.source_id as "sourceId", d.attempts`);
  return rows;
}

export const sendAnnouncementEmailsSchema = z.strictObject({ announcementId: idField });

export interface SendResult {
  sent: number;
  failed: number;
  /** Skipped at send time: opted out since the publish, or no longer a member. */
  skipped: number;
  /** Rows still waiting (`queued`, or `sending` with an expired lease). */
  remaining: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What a send needs per claimed row, read once the batch is claimed. */
type Prepared = {
  id: string;
  email: string;
  isStaff: boolean;
  active: boolean;
  wants: boolean;
};

/**
 * `sendAnnouncementEmails` (`announcement.publish`, scoped like the viewer): claims one batch,
 * commits, sends paced at `MAIL_MAX_PER_SECOND`, records `sent` (with the provider message id)
 * or `failed` (with an error code) and returns the counts. At send time an opted-out recipient is
 * `skipped` (`OPTED_OUT`) and a revoked one `skipped` (`REVOKED`). A read-only organisation is
 * refused (`ORG_READ_ONLY`): queued mail waits for the plan to be renewed.
 */
export async function sendAnnouncementEmails(
  ctx: AuthzCtx,
  rawInput: z.input<typeof sendAnnouncementEmailsSchema>,
  deps: CommunicationsDeps = {},
): Promise<SendResult> {
  const { announcementId } = sendAnnouncementEmailsSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  const limits = limitsOf(deps);
  const clock = clockOf(deps);
  const database = deps.database ?? db();
  const base =
    deps.limits?.BETTER_AUTH_URL ??
    (deps.limits ? "http://localhost:3000" : (env().BETTER_AUTH_URL ?? "http://localhost:3000"));

  // 1. Claim a batch and read what each send needs; commit before any mail leaves.
  const batch = await withTenant(
    ctx,
    async (tx) => {
      const announcement = await loadAnnouncement(tx, ctx, "announcement.publish", announcementId);
      const claimed = await claimDeliveries(tx, {
        orgId: ctx.orgId,
        sourceType: "announcement",
        sourceId: announcementId,
        limit: limits.batch,
        now: clock.now(),
      });
      const { rows: orgRows } = await tx.execute<{ name: string; slug: string; isDemo: boolean }>(
        sql`select name, slug, is_demo as "isDemo" from organizations where id = ${ctx.orgId}::uuid`,
      );
      const org = orgRows[0]!;
      if (claimed.length === 0) return { announcement, org, rows: [] as Prepared[], skipped: 0 };
      const ids = sql.join(
        claimed.map((row) => sql`${row.id}::uuid`),
        sql`, `,
      );
      const { rows } = await tx.execute<Prepared>(sql`
        select d.id, u.email,
               exists (select 1 from memberships m
                        where m.org_id = d.org_id and m.user_id = d.user_id
                          and m.status = 'active' and m.role <> 'resident') as "isStaff",
               exists (select 1 from memberships m
                        where m.org_id = d.org_id and m.user_id = d.user_id
                          and m.status = 'active') as active,
               ${wantsEmailSql()} as wants
          from email_deliveries d
          join "user" u on u.id = d.user_id
         where d.org_id = ${ctx.orgId}::uuid and d.id in (${ids})`);
      // Re-check at send time: a revoked or opted-out recipient is skipped, not sent.
      const skip = (reason: "REVOKED" | "OPTED_OUT", list: Prepared[]) =>
        list.length === 0
          ? Promise.resolve()
          : tx.execute(sql`
              update email_deliveries
                 set status = 'skipped', error_code = ${reason}, locked_until = null,
                     attempts = attempts - 1, updated_at = ${clock.now()}::timestamptz
               where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
                 list.map((row) => sql`${row.id}::uuid`),
                 sql`, `,
               )})`);
      const revoked = rows.filter((row) => !row.active);
      const optedOut = rows.filter((row) => row.active && !row.wants);
      await skip("REVOKED", revoked);
      await skip("OPTED_OUT", optedOut);
      return {
        announcement,
        org,
        rows: rows.filter((row) => row.active && row.wants),
        skipped: revoked.length + optedOut.length,
      };
    },
    database,
  );

  // 2. Send, paced, with no transaction open.
  const outcomes: { id: string; result: Awaited<ReturnType<typeof deliverMail>> }[] = [];
  const deliver = deps.deliver ?? deliverMail;
  const spacing = limits.perSecond > 0 ? 1000 / limits.perSecond : 0;
  for (const row of batch.rows) {
    const started = performance.now();
    const kind = batch.announcement.urgent ? "announcement_urgent" : "announcement";
    const message: MailMessage = {
      ...announcementMail({
        organizationName: batch.org.name,
        title: batch.announcement.title,
        body: batch.announcement.body,
        link: `${base}${row.isStaff ? `/o/${batch.org.slug}/inbox` : "/portal/inbox"}`,
        urgent: batch.announcement.urgent,
      }),
      kind,
      to: row.email,
      orgId: ctx.orgId,
      demo: batch.org.isDemo,
    };
    outcomes.push({ id: row.id, result: await deliver(message) });
    const wait = spacing - (performance.now() - started);
    if (wait > 0) await sleep(wait);
  }

  // 3. Record each outcome, and count what is still waiting.
  const now = clockOf(deps).now();
  const counts = await withTenant(
    ctx,
    async (tx) => {
      for (const { id, result } of outcomes) {
        if (result.ok) {
          await tx.execute(sql`
            update email_deliveries
               set status = 'sent', sent_at = ${now}::timestamptz, locked_until = null,
                   provider_message_id = ${result.providerMessageId}, error_code = null,
                   updated_at = ${now}::timestamptz
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid and status = 'sending'`);
        } else {
          await tx.execute(sql`
            update email_deliveries
               set status = 'failed', locked_until = null, error_code = ${result.errorCode},
                   updated_at = ${now}::timestamptz
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid and status = 'sending'`);
        }
      }
      return remainingOf(tx, ctx.orgId, announcementId, now);
    },
    database,
  );
  return {
    sent: outcomes.filter((o) => o.result.ok).length,
    failed: outcomes.filter((o) => !o.result.ok).length,
    skipped: batch.skipped,
    remaining: counts,
  };
}

async function remainingOf(
  tx: Transaction,
  orgId: string,
  announcementId: string,
  now: Date,
): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from email_deliveries
     where org_id = ${orgId}::uuid and source_type = 'announcement'
       and source_id = ${announcementId}::uuid
       and (status = 'queued' or (status = 'sending' and locked_until < ${now}::timestamptz))`);
  return rows[0]?.n ?? 0;
}

export const retryFailedEmailsSchema = z.strictObject({ announcementId: idField });

/**
 * `retryFailedEmails` (`announcement.publish`): puts `failed` deliveries with fewer than
 * `MAIL_MAX_ATTEMPTS` attempts back in the queue and writes one audit row with the count. Rows at
 * the limit stay `failed` ("Gave up").
 */
export async function retryFailedEmails(
  ctx: AuthzCtx,
  rawInput: z.input<typeof retryFailedEmailsSchema>,
  deps: CommunicationsDeps = {},
): Promise<{ requeued: number }> {
  const { announcementId } = retryFailedEmailsSchema.parse(rawInput);
  authorize(ctx, "announcement.publish");
  const { maxAttempts } = limitsOf(deps);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      await loadAnnouncement(tx, ctx, "announcement.publish", announcementId);
      const { rows } = await tx.execute<{ n: number }>(sql`
        with requeued as (
          update email_deliveries
             set status = 'queued', locked_until = null, updated_at = ${now}::timestamptz
           where org_id = ${ctx.orgId}::uuid and source_type = 'announcement'
             and source_id = ${announcementId}::uuid and status = 'failed'
             and attempts < ${maxAttempts}
          returning id)
        select count(*)::int as n from requeued`);
      const requeued = rows[0]?.n ?? 0;
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "announcement.emails_retried",
        entity: { type: "announcement", id: announcementId },
        after: { requeued },
      });
      return { requeued };
    },
    deps.database ?? db(),
  );
}

/* ---------- the delivery log (announcement.view) ---------- */

export const deliveryLogSchema = z.strictObject({
  announcementId: idField,
  page: z.number().int().min(1).max(100000).optional(),
});

export type DeliverySummary = {
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
  bounced: number;
  /** Failed rows that a retry would re-queue (fewer than `MAIL_MAX_ATTEMPTS` attempts). */
  retryable: number;
};

/** Email counts by status for an announcement, computed from the delivery rows. */
export async function deliverySummary(
  ctx: AuthzCtx,
  rawInput: { announcementId: string },
  deps: CommunicationsDeps = {},
): Promise<DeliverySummary> {
  const { announcementId } = deliveryLogSchema.pick({ announcementId: true }).parse(rawInput);
  authorize(ctx, "announcement.view");
  const { maxAttempts } = limitsOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      await loadAnnouncement(tx, ctx, "announcement.view", announcementId);
      const { rows } = await tx.execute<DeliverySummary>(sql`
        select count(*) filter (where status = 'queued')::int as queued,
               count(*) filter (where status = 'sending')::int as sending,
               count(*) filter (where status = 'sent')::int as sent,
               count(*) filter (where status = 'failed')::int as failed,
               count(*) filter (where status = 'skipped')::int as skipped,
               count(*) filter (where status = 'bounced')::int as bounced,
               count(*) filter (where status = 'failed' and attempts < ${maxAttempts})::int as retryable
          from email_deliveries
         where org_id = ${ctx.orgId}::uuid and source_type = 'announcement'
           and source_id = ${announcementId}::uuid`);
      return rows[0]!;
    },
    deps.database ?? db(),
  );
}

export interface FailureRow {
  id: string;
  toMasked: string;
  errorCode: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  /** At `MAIL_MAX_ATTEMPTS` failed attempts: "Gave up". */
  gaveUp: boolean;
}

export interface FailurePage {
  failures: FailureRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** The failed deliveries of an announcement, paged: masked address, reason, attempts, time. */
export async function listFailures(
  ctx: AuthzCtx,
  rawInput: z.input<typeof deliveryLogSchema>,
  deps: CommunicationsDeps = {},
): Promise<FailurePage> {
  const { announcementId, page = 1 } = deliveryLogSchema.parse(rawInput);
  authorize(ctx, "announcement.view");
  const { maxAttempts } = limitsOf(deps);
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      await loadAnnouncement(tx, ctx, "announcement.view", announcementId);
      const { rows: totals } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from email_deliveries
         where org_id = ${ctx.orgId}::uuid and source_type = 'announcement'
           and source_id = ${announcementId}::uuid and status = 'failed'`);
      const { rows } = await tx.execute<{
        id: string;
        toMasked: string;
        errorCode: string | null;
        attempts: number;
        lastAttemptAt: Date | string | null;
      }>(sql`
        select id, to_masked as "toMasked", error_code as "errorCode", attempts,
               last_attempt_at as "lastAttemptAt"
          from email_deliveries
         where org_id = ${ctx.orgId}::uuid and source_type = 'announcement'
           and source_id = ${announcementId}::uuid and status = 'failed'
         order by last_attempt_at desc nulls last, id
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      return {
        failures: rows.map((row) => ({
          ...row,
          lastAttemptAt: row.lastAttemptAt ? new Date(row.lastAttemptAt) : null,
          gaveUp: row.attempts >= maxAttempts,
        })),
        page,
        pageSize,
        total: totals[0]?.n ?? 0,
      };
    },
    deps.database ?? db(),
  );
}
