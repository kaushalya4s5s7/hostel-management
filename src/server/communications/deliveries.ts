import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import { announcementMail, deliverMail, duesReminderMail, type MailMessage } from "../mail";
import { reminderTitle } from "@/lib/reminders";
import { loadAnnouncement } from "./access";
export { queueAnnouncementEmails, type QueuedEmails } from "./queue";
import { stageOfDedupKey, type ReminderInvoice } from "./reminders";
import { wantsEmailSql } from "./wants-email";
import {
  clockOf,
  EMAIL_DISPATCH_JOB,
  idField,
  jobMaxAttempts,
  pageSizeOf,
  type CommunicationsDeps,
} from "./common";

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

export type ClaimedDelivery = {
  id: string;
  userId: string;
  kind: "announcement" | "announcement_urgent" | "dues_reminder";
  sourceType: "announcement" | "invoice";
  sourceId: string;
  attempts: number;
};

/**
 * Claims up to `limit` deliveries of an organisation: `queued`, or `sending` with an expired
 * lease. `FOR UPDATE SKIP LOCKED` makes two concurrent callers take disjoint rows; the winner
 * sets `sending`, `attempts + 1` and a 60 s lease. Part 2's outbox job claims every source
 * (`sourceType` left out) and, with `retryable`, also the `failed` rows a temporary provider
 * failure left (`MAIL_UNAVAILABLE`, under `maxAttempts`, after `min(2^attempts, 60)` minutes).
 */
export async function claimDeliveries(
  tx: Transaction,
  input: {
    orgId: string;
    sourceType?: "announcement" | "invoice";
    sourceId?: string;
    limit: number;
    now: Date;
    retryable?: { maxAttempts: number };
  },
): Promise<ClaimedDelivery[]> {
  const lease = new Date(input.now.getTime() + LEASE_MS);
  const retry = input.retryable ? retryableSql(input.retryable.maxAttempts, input.now) : sql`false`;
  const { rows } = await tx.execute<ClaimedDelivery>(sql`
    with picked as (
      select id from email_deliveries
       where org_id = ${input.orgId}::uuid
         and (${input.sourceType ?? null}::text is null or source_type = ${input.sourceType ?? null})
         and (${input.sourceId ?? null}::uuid is null or source_id = ${input.sourceId ?? null}::uuid)
         and (status = 'queued' or (status = 'sending' and locked_until < ${input.now}::timestamptz)
              or ${retry})
       order by created_at, id
       limit ${input.limit}
       for update skip locked)
    update email_deliveries d
       set status = 'sending', attempts = d.attempts + 1,
           locked_until = ${lease}::timestamptz, last_attempt_at = ${input.now}::timestamptz,
           updated_at = ${input.now}::timestamptz
      from picked
     where d.id = picked.id
    returning d.id, d.user_id as "userId", d.kind, d.source_type as "sourceType",
              d.source_id as "sourceId", d.attempts`);
  return rows;
}

/**
 * A `failed` row the dispatcher may send again by itself: the provider was unavailable, attempts
 * are left, and the backoff `min(2^attempts, 60)` minutes (the runner's own formula) has passed.
 */
export function retryableSql(maxAttempts: number, now: Date, alias = "email_deliveries") {
  const t = sql.raw(alias);
  return sql`(${t}.status = 'failed' and ${t}.error_code = 'MAIL_UNAVAILABLE'
        and ${t}.attempts < ${maxAttempts}
        and ${t}.last_attempt_at + least(2 ^ ${t}.attempts, 60) * interval '1 minute' <= ${now}::timestamptz)`;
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
export type Prepared = {
  id: string;
  email: string;
  isStaff: boolean;
  active: boolean;
  wants: boolean;
  kind: ClaimedDelivery["kind"];
  sourceType: ClaimedDelivery["sourceType"];
  sourceId: string;
  dedupKey: string;
};

export type SkipReason = "REVOKED" | "OPTED_OUT" | "NOT_DUE" | "ORG_CLOSED";

/** Marks claimed (or queued) rows `skipped` with a reason and gives the attempt back. */
export async function skipDeliveries(
  tx: Transaction,
  orgId: string,
  ids: readonly string[],
  reason: SkipReason,
  now: Date,
): Promise<void> {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update email_deliveries
       set status = 'skipped', error_code = ${reason}, locked_until = null,
           attempts = greatest(attempts - 1, 0), updated_at = ${now}::timestamptz
     where org_id = ${orgId}::uuid and id in (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})`);
}

/**
 * Reads what each claimed row needs to be sent (address, staff flag, active membership,
 * preference) and re-checks it: a revoked recipient is `skipped`/`REVOKED`, an opted-out one
 * `skipped`/`OPTED_OUT`, each giving its attempt back. Returns the rows still to send.
 */
export async function prepareClaimed(
  tx: Transaction,
  orgId: string,
  claimed: readonly ClaimedDelivery[],
  now: Date,
): Promise<{ rows: Prepared[]; skipped: number }> {
  if (claimed.length === 0) return { rows: [], skipped: 0 };
  const ids = sql.join(
    claimed.map((row) => sql`${row.id}::uuid`),
    sql`, `,
  );
  const { rows } = await tx.execute<Prepared>(sql`
    select d.id, u.email, d.kind, d.source_type as "sourceType", d.source_id as "sourceId",
           d.dedup_key as "dedupKey",
           exists (select 1 from memberships m
                    where m.org_id = d.org_id and m.user_id = d.user_id
                      and m.status = 'active' and m.role <> 'resident') as "isStaff",
           exists (select 1 from memberships m
                    where m.org_id = d.org_id and m.user_id = d.user_id
                      and m.status = 'active') as active,
           ${wantsEmailSql(orgId, sql`d.user_id`, sql`d.kind`)} as wants
      from email_deliveries d
      join "user" u on u.id = d.user_id
     where d.org_id = ${orgId}::uuid and d.id in (${ids})`);
  const revoked = rows.filter((row) => !row.active);
  const optedOut = rows.filter((row) => row.active && !row.wants);
  await skipDeliveries(
    tx,
    orgId,
    revoked.map((row) => row.id),
    "REVOKED",
    now,
  );
  await skipDeliveries(
    tx,
    orgId,
    optedOut.map((row) => row.id),
    "OPTED_OUT",
    now,
  );
  return {
    rows: rows.filter((row) => row.active && row.wants),
    skipped: revoked.length + optedOut.length,
  };
}

export type DeliveryOrg = {
  id: string;
  name: string;
  slug: string;
  isDemo: boolean;
};

/** What the mail of each kind is made from, read once per batch. */
export interface RenderSources {
  base: string;
  announcements: ReadonlyMap<string, { title: string; body: string; urgent: boolean }>;
  /** The invoices of reminder deliveries that are still due (`loadReminderInvoices`). */
  invoices?: ReadonlyMap<string, ReminderInvoice>;
}

/**
 * The mail of one delivery, from current rows: an announcement's own words with a link to the
 * recipient's inbox. `null` when the delivery's kind has no source here (the caller records it).
 */
export function renderDelivery(
  row: Prepared,
  org: DeliveryOrg,
  sources: RenderSources,
): MailMessage | null {
  if (row.kind === "announcement" || row.kind === "announcement_urgent") {
    const announcement = sources.announcements.get(row.sourceId);
    if (!announcement) return null;
    return {
      ...announcementMail({
        organizationName: org.name,
        title: announcement.title,
        body: announcement.body,
        link: `${sources.base}${row.isStaff ? `/o/${org.slug}/inbox` : "/portal/inbox"}`,
        urgent: announcement.urgent,
      }),
      kind: announcement.urgent ? "announcement_urgent" : "announcement",
      to: row.email,
      orgId: org.id,
      demo: org.isDemo,
      tags: { org: org.id, delivery: row.id },
    };
  }
  if (row.kind === "dues_reminder") {
    const invoice = sources.invoices?.get(row.sourceId);
    const stage = stageOfDedupKey(row.dedupKey);
    if (!invoice || stage === null) return null;
    return {
      ...duesReminderMail({
        organizationName: org.name,
        title: reminderTitle(stage),
        invoiceNumber: invoice.number,
        dueDate: formatDueDate(invoice.dueDate),
        propertyName: invoice.propertyName,
        link: `${sources.base}/portal/invoices/${row.sourceId}`,
      }),
      to: row.email,
      orgId: org.id,
      demo: org.isDemo,
      tags: { org: org.id, delivery: row.id },
    };
  }
  return null;
}

/** "2027-01-12" as "12 Jan 2027". */
function formatDueDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export type Outcome = { id: string; result: Awaited<ReturnType<typeof deliverMail>> };

/** Records each send's outcome: `sent` with the provider message id, or `failed` with the code. */
export async function recordOutcomes(
  tx: Transaction,
  orgId: string,
  outcomes: readonly Outcome[],
  now: Date,
): Promise<void> {
  for (const { id, result } of outcomes) {
    if (result.ok) {
      await tx.execute(sql`
        update email_deliveries
           set status = 'sent', sent_at = ${now}::timestamptz, locked_until = null,
               provider_message_id = ${result.providerMessageId}, error_code = null,
               updated_at = ${now}::timestamptz
         where org_id = ${orgId}::uuid and id = ${id}::uuid and status = 'sending'`);
    } else {
      await tx.execute(sql`
        update email_deliveries
           set status = 'failed', locked_until = null, error_code = ${result.errorCode},
               updated_at = ${now}::timestamptz
         where org_id = ${orgId}::uuid and id = ${id}::uuid and status = 'sending'`);
    }
  }
}

/** Sleeps so sends keep to `perSecond`; the caller measures each send. */
export async function pace(startedAt: number, perSecond: number): Promise<void> {
  const spacing = perSecond > 0 ? 1000 / perSecond : 0;
  const wait = spacing - (performance.now() - startedAt);
  if (wait > 0) await sleep(wait);
}

/**
 * `sendAnnouncementEmails` (`announcement.publish`, scoped like the viewer): claims one batch,
 * commits, sends paced at `MAIL_MAX_PER_SECOND`, records `sent` (with the provider message id)
 * or `failed` (with an error code) and returns the counts. At send time an opted-out recipient is
 * `skipped` (`OPTED_OUT`) and a revoked one `skipped` (`REVOKED`). A read-only organisation is
 * refused (`ORG_READ_ONLY`): queued mail waits for the plan to be renewed. Part 2's dispatch job
 * sends the same rows without a page; the two claim disjoint rows.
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
      const { rows: orgRows } = await tx.execute<DeliveryOrg>(
        sql`select id, name, slug, is_demo as "isDemo" from organizations where id = ${ctx.orgId}::uuid`,
      );
      const org = orgRows[0]!;
      const prepared = await prepareClaimed(tx, ctx.orgId, claimed, clock.now());
      return { announcement, org, rows: prepared.rows, skipped: prepared.skipped };
    },
    database,
  );

  // 2. Send, paced, with no transaction open.
  const outcomes: Outcome[] = [];
  const deliver = deps.deliver ?? deliverMail;
  const sources: RenderSources = {
    base,
    announcements: new Map([[announcementId, batch.announcement]]),
  };
  for (const row of batch.rows) {
    const started = performance.now();
    const message = renderDelivery(row, batch.org, sources)!;
    outcomes.push({ id: row.id, result: await deliver(message) });
    await pace(started, limits.perSecond);
  }

  // 3. Record each outcome, and count what is still waiting.
  const now = clockOf(deps).now();
  const counts = await withTenant(
    ctx,
    async (tx) => {
      await recordOutcomes(tx, ctx.orgId, outcomes, now);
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
      // The outbox sends them without a page (part 2); each retry gets its own job.
      if (requeued > 0) {
        await enqueue(tx, {
          orgId: ctx.orgId,
          type: EMAIL_DISPATCH_JOB,
          maxAttempts: jobMaxAttempts(deps),
        });
      }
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
