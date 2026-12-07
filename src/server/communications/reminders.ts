import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { addDays, currentStage, reminderTitle } from "@/lib/reminders";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import type { Transaction } from "../db/tenant";
import { amountDue } from "../billing/balance";
import { inList } from "../db/in-list";
import { env } from "../env";
import { enqueue } from "../jobs/queue";
import type { JobHandler } from "../jobs/registry";
import { logger } from "../logger";
import { EMAIL_DISPATCH_JOB } from "./common";
import { organisationStatus } from "./org-status";

/*
 * The dues reminder sweep (spec "Scheduled dues reminders", A150–A152): once a day per
 * organisation, one in-app notification and one email delivery per invoice and stage, written
 * set-based in chunks and deduplicated by their keys. Payment state is read only through
 * billing's `amountDue` and the statuses below, so payments (feature 6) stop reminders without a
 * change here.
 */

export const DUES_REMINDERS_JOB = "communications.dues_reminders";

/** The invoice kinds that are payable on their own (an adjustment changes another's amount due). */
export const REMINDER_KINDS = ["cycle", "adhoc", "deposit"] as const;
/** The statuses of an invoice that may still be reminded. */
export const REMINDER_STATUSES = ["issued", "partially_paid"] as const;

const list = (values: readonly string[]): SQL =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

export interface CandidateWindow {
  /** Earliest and latest due date (inclusive) worth looking at today. */
  from: string;
  to: string;
}

/** Due dates whose current stage could be today's: a prefilter, the stage rule is `currentStage`. */
export function candidateWindow(
  utcToday: string,
  offsets: readonly number[],
  catchUpDays: number,
): CandidateWindow {
  const first = Math.min(...offsets);
  const last = Math.max(...offsets);
  // One day of margin each way for the property's time zone.
  return { from: addDays(utcToday, -last - catchUpDays - 1), to: addDays(utcToday, -first + 1) };
}

/**
 * One keyset page of remindable invoices: payable kind, `issued` or `partially_paid`, a due date
 * in the window, whose resident has a portal account with an active resident membership. It
 * reads nothing about payments: the amount due is `amountDue`'s.
 */
export function candidateInvoicesSql(input: {
  orgId: string;
  afterId: string | null;
  chunk: number;
  window: CandidateWindow;
}): SQL {
  return sql`
    select i.id, i.due_date::text as "dueDate", p.timezone, r.user_id as "userId"
      from invoices i
      join properties p on p.id = i.property_id and p.org_id = i.org_id
      join residents r on r.id = i.resident_id and r.org_id = i.org_id
     where i.org_id = ${input.orgId}::uuid
       and i.kind in (${list(REMINDER_KINDS)})
       and i.status in (${list(REMINDER_STATUSES)})
       and i.due_date between ${input.window.from}::date and ${input.window.to}::date
       and r.user_id is not null
       and exists (select 1 from memberships m
                    where m.org_id = i.org_id and m.user_id = r.user_id
                      and m.role = 'resident' and m.status = 'active')
       and (${input.afterId}::uuid is null or i.id > ${input.afterId}::uuid)
     order by i.id
     limit ${input.chunk}`;
}

type Candidate = { id: string; dueDate: string; timezone: string; userId: string };

type Counts = { notifications: number; queued: number; skipped: number };

/** The notification and the delivery of every (invoice, stage), set-based, deduplicated. */
async function writeReminders(
  tx: Transaction,
  orgId: string,
  rows: readonly { invoiceId: string; stage: number; userId: string }[],
  now: Date,
): Promise<Counts> {
  const json = JSON.stringify(
    rows.map((row) => ({
      invoice_id: row.invoiceId,
      stage: row.stage,
      user_id: row.userId,
      title: reminderTitle(row.stage),
    })),
  );
  const wants = sql`(not exists (
      select 1 from notification_preferences np
       where np.org_id = ${orgId}::uuid and np.user_id = x.user_id
         and np.kind = 'dues_reminder' and np.channel = 'email' and np.enabled = false))`;
  const { rows: result } = await tx.execute<{
    notifications: number;
    queued: number;
    skipped: number;
  }>(sql`
    with x as (
      select * from jsonb_to_recordset(${json}::jsonb)
        as t(invoice_id uuid, stage int, user_id text, title text)),
    n as (
      insert into notifications (org_id, user_id, kind, title, link, dedup_key, created_at)
      select ${orgId}::uuid, x.user_id, 'dues_reminder', x.title,
             '/portal/invoices/' || x.invoice_id,
             'reminder:' || x.invoice_id || ':' || x.stage, ${now}::timestamptz
        from x
      on conflict (org_id, user_id, dedup_key) do nothing
      returning 1),
    d as (
      insert into email_deliveries
        (org_id, source_type, source_id, user_id, to_masked, kind, status, error_code, dedup_key,
         created_at, updated_at)
      select ${orgId}::uuid, 'invoice', x.invoice_id, x.user_id,
             left(u.email, 1) || '•••@' || split_part(u.email, '@', 2), 'dues_reminder',
             case when ${wants} then 'queued' else 'skipped' end,
             case when ${wants} then null else 'OPTED_OUT' end,
             'reminder:' || x.invoice_id || ':' || x.stage || ':' || x.user_id || ':email',
             ${now}::timestamptz, ${now}::timestamptz
        from x join "user" u on u.id = x.user_id
      on conflict (org_id, dedup_key) do nothing
      returning status)
    select (select count(*) from n)::int as notifications,
           count(*) filter (where d.status = 'queued')::int as queued,
           count(*) filter (where d.status = 'skipped')::int as skipped
      from d`);
  return result[0] ?? { notifications: 0, queued: 0, skipped: 0 };
}

/**
 * The job `communications.dues_reminders` (daily, ADR-026): writes today's reminders for the
 * organisation. `read_only` and `closed` organisations get nothing (a late "due today" would be
 * wrong; the next stage after renewal still goes). The walk pages invoices by id, one chunk per
 * call: the runner commits each call, so each chunk is its own transaction, and `{ done: false }`
 * has it claim the job again at once (until its deadline). The place is kept in the job's payload
 * (`afterId`). A retried chunk or a rerun writes nothing more: the dedup keys absorb it.
 */
export const handleDuesReminders: JobHandler = async (tx, job, context) => {
  const limits = context.services.limits;
  const offsets = limits?.DUES_REMINDER_OFFSETS ?? env().DUES_REMINDER_OFFSETS;
  const catchUp = limits?.DUES_REMINDER_CATCH_UP_DAYS ?? env().DUES_REMINDER_CATCH_UP_DAYS;
  const chunk = limits?.DUES_REMINDER_CHUNK ?? env().DUES_REMINDER_CHUNK;
  const graceDays = limits?.GRACE_DAYS ?? env().GRACE_DAYS;
  const maxAttempts = limits?.JOB_MAX_ATTEMPTS ?? env().JOB_MAX_ATTEMPTS;
  const now = context.clock.now();
  const orgId = job.orgId;

  const status = await organisationStatus(tx, orgId, now, graceDays);
  if (status === "read_only" || status === "closed") return { done: true };

  const utcToday = now.toISOString().slice(0, 10);
  const window = candidateWindow(utcToday, offsets, catchUp);
  const startAfter = typeof job.payload.afterId === "string" ? job.payload.afterId : null;
  let afterId = startAfter;
  const totals: Counts = { notifications: 0, queued: 0, skipped: 0 };
  const todayOf = new Map<string, string>();
  let finished = false;

  {
    const { rows } = await tx.execute<Candidate>(
      candidateInvoicesSql({ orgId, afterId, chunk, window }),
    );
    if (rows.length > 0) {
      afterId = rows[rows.length - 1]!.id;
      const staged = rows.flatMap((row) => {
        let today = todayOf.get(row.timezone);
        if (!today) {
          today = propertyDate(now, row.timezone);
          todayOf.set(row.timezone, today);
        }
        const stage = currentStage(row.dueDate, today, offsets, catchUp);
        return stage === null ? [] : [{ invoiceId: row.id, stage, userId: row.userId }];
      });
      const due = await amountDue(
        tx,
        staged.map((row) => row.invoiceId),
      );
      const owed = staged.filter((row) => (due.get(row.invoiceId) ?? 0) > 0);
      if (owed.length > 0) {
        const counts = await writeReminders(tx, orgId, owed, now);
        totals.notifications += counts.notifications;
        totals.queued += counts.queued;
        totals.skipped += counts.skipped;
        if (counts.notifications + counts.queued + counts.skipped > 0) {
          await recordAudit(tx, {
            orgId,
            actor: null,
            action: "reminders.queued",
            entity: { type: "job", id: job.id },
            requestId: job.id,
            after: {
              date: utcToday,
              notifications: counts.notifications,
              deliveriesQueued: counts.queued,
              deliveriesSkipped: counts.skipped,
            },
          });
        }
      }
    }
    finished = rows.length < chunk;
  }

  if (!finished) {
    await tx.execute(sql`
      update jobs set payload = payload || jsonb_build_object('afterId', ${afterId}::text)
       where id = ${job.id}::uuid`);
  }
  if (totals.queued > 0) {
    await enqueue(tx, {
      orgId,
      type: EMAIL_DISPATCH_JOB,
      dedupKey: `email_dispatch:reminders:${job.id}${startAfter ? `:${startAfter}` : ""}`,
      maxAttempts,
    });
  }
  try {
    logger().info(
      { reason: "reminders.sweep", orgId, date: utcToday, ...totals, done: finished },
      "reminder sweep",
    );
  } catch {
    // Logging must not undo the sweep (and the logger needs the app's configuration).
  }
  return { done: finished };
};

export interface ReminderInvoice {
  number: string;
  dueDate: string;
  propertyName: string;
}

/**
 * The invoices a batch of reminder deliveries is about, as they are now: only those still
 * `issued` or `partially_paid` with an amount due above 0 (read through `amountDue`). The others
 * are not in the map: the dispatcher skips them as `NOT_DUE`.
 */
export async function loadReminderInvoices(
  tx: Transaction,
  orgId: string,
  invoiceIds: readonly string[],
): Promise<Map<string, ReminderInvoice>> {
  const found = new Map<string, ReminderInvoice>();
  if (invoiceIds.length === 0) return found;
  const { rows } = await tx.execute<{
    id: string;
    number: string;
    dueDate: string;
    propertyName: string;
  }>(sql`
    select i.id, i.number, i.due_date::text as "dueDate", p.name as "propertyName"
      from invoices i
      join properties p on p.id = i.property_id and p.org_id = i.org_id
     where i.org_id = ${orgId}::uuid and ${inList(sql`i.id::text`, invoiceIds)}
       and i.status in (${list(REMINDER_STATUSES)})`);
  const due = await amountDue(
    tx,
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    if ((due.get(row.id) ?? 0) > 0) {
      found.set(row.id, {
        number: row.number,
        dueDate: row.dueDate,
        propertyName: row.propertyName,
      });
    }
  }
  return found;
}

/** The stage a reminder delivery is for, from its dedup key `reminder:<invoice>:<stage>:…`. */
export function stageOfDedupKey(dedupKey: string): number | null {
  const match = /^reminder:[0-9a-f-]{36}:(-?\d+):/.exec(dedupKey);
  return match ? Number(match[1]) : null;
}
