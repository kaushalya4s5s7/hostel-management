import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../db/tenant";
import { env } from "../env";
import type { JobHandler } from "../jobs/registry";
import { logger } from "../logger";
import { deliverMail, type MailMessage } from "../mail";
import { EMAIL_DISPATCH_JOB } from "./common";
import {
  claimDeliveries,
  pace,
  prepareClaimed,
  recordOutcomes,
  renderDelivery,
  retryableSql,
  skipDeliveries,
  type DeliveryOrg,
  type Outcome,
  type RenderSources,
} from "./deliveries";
import { organisationStatus } from "./org-status";
import { loadReminderInvoices } from "./reminders";

export { EMAIL_DISPATCH_JOB };

const DAY_MS = 86_400_000;

/**
 * The job `communications.email_dispatch` (spec "Outbox dispatch", ADR-023): sends one batch of
 * the organisation's queued email deliveries, any source, without anyone keeping a page open.
 * It runs in the job's own transaction: claim (with the automatic retries of temporary
 * failures), re-check each recipient, send paced, record. A mail failure is recorded on the
 * delivery and never thrown; a database error throws and rolls the whole batch back (the rows
 * return to their earlier state and the runner retries the job: at least once, KD90's residual).
 *
 * - `read_only`: sends nothing, tries again in 24 hours (queued mail waits for renewal);
 * - `closed`: `queued` and automatically retryable rows become `skipped`/`ORG_CLOSED`;
 * - otherwise it returns `{ done: false }` while claimable rows remain, `{ done: false,
 *   runAfter }` while only waiting retries remain, and `{ done: true }` when nothing is left.
 */
export const handleEmailDispatch: JobHandler = async (tx, job, context) => {
  const limits = context.services.limits;
  const batch = limits?.MAIL_DISPATCH_BATCH ?? env().MAIL_DISPATCH_BATCH;
  const perSecond = limits?.MAIL_MAX_PER_SECOND ?? env().MAIL_MAX_PER_SECOND;
  const maxAttempts = limits?.MAIL_MAX_ATTEMPTS ?? env().MAIL_MAX_ATTEMPTS;
  const graceDays = limits?.GRACE_DAYS ?? env().GRACE_DAYS;
  const now = context.clock.now();
  const orgId = job.orgId;

  const status = await organisationStatus(tx, orgId, now, graceDays);
  if (status === "read_only") return { done: false, runAfter: new Date(now.getTime() + DAY_MS) };
  if (status === "closed") {
    await tx.execute(sql`
      update email_deliveries
         set status = 'skipped', error_code = 'ORG_CLOSED', locked_until = null,
             updated_at = ${now}::timestamptz
       where org_id = ${orgId}::uuid
         and (status = 'queued'
              or (status = 'failed' and error_code = 'MAIL_UNAVAILABLE' and attempts < ${maxAttempts}))`);
    return { done: true };
  }

  const claimed = await claimDeliveries(tx, {
    orgId,
    limit: batch,
    now,
    retryable: { maxAttempts },
  });
  const prepared = await prepareClaimed(tx, orgId, claimed, now);
  // A reminder is sent only while the invoice still asks for money (A152): re-read it now.
  const reminderRows = prepared.rows.filter((row) => row.kind === "dues_reminder");
  const invoices = await loadReminderInvoices(tx, orgId, [
    ...new Set(reminderRows.map((row) => row.sourceId)),
  ]);
  const notDue = reminderRows.filter((row) => !invoices.has(row.sourceId));
  await skipDeliveries(
    tx,
    orgId,
    notDue.map((row) => row.id),
    "NOT_DUE",
    now,
  );
  prepared.rows = prepared.rows.filter((row) => !notDue.includes(row));
  prepared.skipped += notDue.length;
  const outcomes: Outcome[] = [];
  if (prepared.rows.length > 0) {
    const { rows: orgRows } = await tx.execute<DeliveryOrg>(
      sql`select id, name, slug, is_demo as "isDemo" from organizations where id = ${orgId}::uuid`,
    );
    const org = orgRows[0]!;
    const sources = {
      ...(await loadSources(tx, orgId, prepared.rows, context.services.baseUrl)),
      invoices,
    };
    const deliver = context.services.deliverMail ?? deliverMail;
    for (const row of prepared.rows) {
      const started = performance.now();
      const message: MailMessage | null = renderDelivery(row, org, sources);
      outcomes.push({
        id: row.id,
        result: message ? await deliver(message) : { ok: false, errorCode: "MAIL_REJECTED" },
      });
      await pace(started, perSecond);
    }
    await recordOutcomes(tx, orgId, outcomes, context.clock.now());
  }

  const next = await nextState(tx, orgId, now, maxAttempts);
  try {
    logger().info(
      {
        reason: "mail.dispatch",
        orgId,
        sent: outcomes.filter((o) => o.result.ok).length,
        failed: outcomes.filter((o) => !o.result.ok).length,
        skipped: prepared.skipped,
        remaining: next.ready,
      },
      "mail dispatch",
    );
  } catch {
    // Logging must not undo a send (and the logger needs the app's configuration).
  }
  if (next.ready > 0) return { done: false };
  if (next.retryAt) return { done: false, runAfter: next.retryAt };
  return { done: true };
};

/** The rows the mail of each kind is made from (announcements now; invoices in ticket 02). */
async function loadSources(
  tx: Transaction,
  orgId: string,
  rows: readonly { kind: string; sourceId: string }[],
  baseUrl?: string,
): Promise<RenderSources> {
  const announcementIds = [
    ...new Set(
      rows
        .filter((row) => row.kind === "announcement" || row.kind === "announcement_urgent")
        .map((row) => row.sourceId),
    ),
  ];
  const announcements = new Map<string, { title: string; body: string; urgent: boolean }>();
  if (announcementIds.length > 0) {
    const { rows: found } = await tx.execute<{
      id: string;
      title: string;
      body: string;
      urgent: boolean;
    }>(sql`
      select id, title, body, urgent from announcements
       where org_id = ${orgId}::uuid and id in (${sql.join(
         announcementIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
    for (const row of found) announcements.set(row.id, row);
  }
  return {
    base: baseUrl ?? env().BETTER_AUTH_URL ?? "http://localhost:3000",
    announcements,
  };
}

/** What is left after a batch: rows claimable now, and when the earliest waiting retry is due. */
async function nextState(
  tx: Transaction,
  orgId: string,
  now: Date,
  maxAttempts: number,
): Promise<{ ready: number; retryAt: Date | null }> {
  const { rows } = await tx.execute<{ ready: number; retry_ms: string | null }>(sql`
    select count(*) filter (
             where status = 'queued'
                or (status = 'sending' and locked_until < ${now}::timestamptz)
                or ${retryableSql(maxAttempts, now)})::int as ready,
           (extract(epoch from min(last_attempt_at + least(2 ^ attempts, 60) * interval '1 minute')
              filter (where status = 'failed' and error_code = 'MAIL_UNAVAILABLE'
                        and attempts < ${maxAttempts})) * 1000)::bigint::text as retry_ms
      from email_deliveries
     where org_id = ${orgId}::uuid`);
  const row = rows[0]!;
  return { ready: row.ready, retryAt: row.retry_ms ? new Date(Number(row.retry_ms)) : null };
}
