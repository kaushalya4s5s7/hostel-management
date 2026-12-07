import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { DELIVERY_STATUSES, type DeliveryStatus } from "@/lib/notifications";
import { addDays, reminderTitle, type NotSentReason } from "@/lib/reminders";
import { recordAudit } from "../audit/record";
import { amountDue } from "../billing/balance";
import { loadInvoice } from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import {
  clockOf,
  EMAIL_DISPATCH_JOB,
  jobMaxAttempts,
  pageSizeOf,
  UUID,
  type CommunicationsDeps,
} from "./common";

/*
 * The reminder delivery log for finance staff (spec "The reminder delivery log"): what the sweep
 * wrote for one invoice, the failed and bounced reminder emails of the organisation, and a retry.
 * Reading is `ledger.view` at `all` inside the caller's property scope (the rule `listInvoices`
 * applies); retrying is `billing.invoice`, a write, so a read-only organisation refuses it. Only
 * masked addresses and codes are shown.
 */

/** Staff only: a resident's own-grant of `ledger.view` must not reach these reads. */
function staffScope(ctx: AuthzCtx, permission: "ledger.view" | "billing.invoice"): SQL {
  if (authorize(ctx, permission) !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  return ctx.propertyScope === "all"
    ? sql`true`
    : inList(sql`i.property_id::text`, ctx.propertyScope);
}

function offsetsOf(deps: CommunicationsDeps): readonly number[] {
  return (
    deps.limits?.DUES_REMINDER_OFFSETS ?? (deps.limits ? [-3, 0, 3] : env().DUES_REMINDER_OFFSETS)
  );
}

const maxAttemptsOf = (deps: CommunicationsDeps) =>
  deps.limits?.MAIL_MAX_ATTEMPTS ?? (deps.limits ? 5 : env().MAIL_MAX_ATTEMPTS);

/* ---------- one invoice ---------- */

export const reminderLogSchema = z.strictObject({ invoiceId: z.string().max(64) });

export interface ReminderStageRow {
  offset: number;
  title: string;
  /** The day the stage falls on, in the property's time zone. */
  plannedDate: string;
  state: "sent" | "planned" | "not_sent";
  /** When the in-app reminder was written. */
  notifiedAt: Date | null;
  email: {
    status: DeliveryStatus;
    errorCode: string | null;
    attempts: number;
    toMasked: string;
    /** Failed at `MAIL_MAX_ATTEMPTS`: "Gave up". */
    gaveUp: boolean;
  } | null;
  reason: NotSentReason | null;
}

export interface ReminderLog {
  invoiceId: string;
  invoiceNumber: string;
  stages: ReminderStageRow[];
  /** At least one failed reminder email a retry would re-queue. */
  retryable: number;
}

/** The planned stages of one invoice and what happened at each (`ledger.view`, scoped). */
export async function reminderLog(
  ctx: AuthzCtx,
  rawInput: z.input<typeof reminderLogSchema>,
  deps: CommunicationsDeps = {},
): Promise<ReminderLog> {
  const { invoiceId } = reminderLogSchema.parse(rawInput);
  authorize(ctx, "ledger.view");
  const offsets = [...offsetsOf(deps)].sort((a, b) => a - b);
  const maxAttempts = maxAttemptsOf(deps);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const invoice = await loadInvoice(tx, ctx, "ledger.view", invoiceId);
      const { rows: facts } = await tx.execute<{
        timezone: string | null;
        portal: boolean;
      }>(sql`
        select p.timezone,
               exists (select 1 from residents r
                         join memberships m on m.org_id = r.org_id and m.user_id = r.user_id
                                           and m.role = 'resident' and m.status = 'active'
                        where r.id = ${invoice.residentId}::uuid and r.org_id = ${ctx.orgId}::uuid
                          and r.user_id is not null) as portal
          from properties p
         where p.id = ${invoice.propertyId}::uuid and p.org_id = ${ctx.orgId}::uuid`);
      const timezone = facts[0]?.timezone ?? DEFAULT_TIME_ZONE;
      const portal = facts[0]?.portal ?? false;
      const today = propertyDate(now, timezone);

      const { rows: notified } = await tx.execute<{ dedupKey: string; createdAt: Date | string }>(
        sql`select dedup_key as "dedupKey", created_at as "createdAt" from notifications
             where org_id = ${ctx.orgId}::uuid and kind = 'dues_reminder'
               and dedup_key like ${`reminder:${invoice.id}:%`}`,
      );
      const { rows: mails } = await tx.execute<{
        dedupKey: string;
        status: DeliveryStatus;
        errorCode: string | null;
        attempts: number;
        toMasked: string;
      }>(sql`
        select dedup_key as "dedupKey", status, error_code as "errorCode", attempts,
               to_masked as "toMasked"
          from email_deliveries
         where org_id = ${ctx.orgId}::uuid and source_type = 'invoice'
           and source_id = ${invoice.id}::uuid and kind = 'dues_reminder'`);
      const due = (await amountDue(tx, [invoice.id])).get(invoice.id) ?? 0;

      const stages = offsets.map<ReminderStageRow>((offset) => {
        const plannedDate = addDays(invoice.dueDate, offset);
        const note = notified.find((row) => row.dedupKey === `reminder:${invoice.id}:${offset}`);
        const mail = mails.find((row) =>
          row.dedupKey.startsWith(`reminder:${invoice.id}:${offset}:`),
        );
        const base = { offset, title: reminderTitle(offset), plannedDate };
        const email = mail
          ? {
              status: mail.status,
              errorCode: mail.errorCode,
              attempts: mail.attempts,
              toMasked: mail.toMasked,
              gaveUp: mail.status === "failed" && mail.attempts >= maxAttempts,
            }
          : null;
        if (note || mail) {
          return {
            ...base,
            state: "sent",
            notifiedAt: note ? new Date(note.createdAt) : null,
            email,
            reason: null,
          };
        }
        if (plannedDate > today) {
          return { ...base, state: "planned", notifiedAt: null, email: null, reason: null };
        }
        const reason: NotSentReason | null = !portal
          ? "NO_PORTAL_ACCOUNT"
          : invoice.status === "void"
            ? "VOID"
            : due <= 0
              ? "NOT_DUE"
              : null;
        return { ...base, state: "not_sent", notifiedAt: null, email: null, reason };
      });
      return {
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
        stages,
        retryable: mails.filter((mail) => mail.status === "failed" && mail.attempts < maxAttempts)
          .length,
      };
    },
    deps.database ?? db(),
  );
}

/* ---------- the organisation's failures ---------- */

export const listReminderFailuresSchema = z.strictObject({
  page: z.number().int().min(1).max(100000).optional(),
});

export interface ReminderFailureRow {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  stage: number | null;
  toMasked: string;
  status: "failed" | "bounced";
  errorCode: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  gaveUp: boolean;
}

export interface ReminderFailurePage {
  failures: ReminderFailureRow[];
  page: number;
  pageSize: number;
  total: number;
  /** Reminder emails by status in the last 30 days (by when they were queued). */
  counts: Record<DeliveryStatus, number>;
  /** Failed rows a "Retry all failed" would re-queue. */
  retryable: number;
}

const THIRTY_DAYS_MS = 30 * 86_400_000;

/** Failed and bounced reminder emails, newest attempt first, with 30-day counts (`ledger.view`). */
export async function listReminderFailures(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listReminderFailuresSchema> = {},
  deps: CommunicationsDeps = {},
): Promise<ReminderFailurePage> {
  const { page = 1 } = listReminderFailuresSchema.parse(rawInput);
  const scope = staffScope(ctx, "ledger.view");
  const pageSize = pageSizeOf(deps);
  const maxAttempts = maxAttemptsOf(deps);
  const since = new Date(clockOf(deps).now().getTime() - THIRTY_DAYS_MS);
  return withTenant(
    ctx,
    async (tx) => {
      const from = sql`
        from email_deliveries d
        join invoices i on i.id = d.source_id and i.org_id = d.org_id
       where d.org_id = ${ctx.orgId}::uuid and d.source_type = 'invoice'
         and d.kind = 'dues_reminder' and ${scope}`;
      const { rows: totals } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n ${from} and d.status in ('failed', 'bounced')`,
      );
      const { rows } = await tx.execute<{
        id: string;
        invoiceId: string;
        invoiceNumber: string;
        stage: number | null;
        toMasked: string;
        status: "failed" | "bounced";
        errorCode: string | null;
        attempts: number;
        lastAttemptAt: Date | string | null;
      }>(sql`
        select d.id, i.id as "invoiceId", i.number as "invoiceNumber",
               (regexp_match(d.dedup_key, '^reminder:[0-9a-f-]{36}:(-?[0-9]+):'))[1]::int as stage,
               d.to_masked as "toMasked", d.status, d.error_code as "errorCode", d.attempts,
               d.last_attempt_at as "lastAttemptAt"
        ${from} and d.status in ('failed', 'bounced')
        order by d.last_attempt_at desc nulls last, d.id
        limit ${pageSize} offset ${(page - 1) * pageSize}`);
      const { rows: counted } = await tx.execute<{ status: DeliveryStatus; n: number }>(sql`
        select d.status, count(*)::int as n ${from} and d.created_at >= ${since}::timestamptz
        group by d.status`);
      const { rows: retryable } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n ${from} and d.status = 'failed' and d.attempts < ${maxAttempts}`,
      );
      const counts = Object.fromEntries(DELIVERY_STATUSES.map((status) => [status, 0])) as Record<
        DeliveryStatus,
        number
      >;
      for (const row of counted) counts[row.status] = row.n;
      return {
        failures: rows.map((row) => ({
          ...row,
          lastAttemptAt: row.lastAttemptAt ? new Date(row.lastAttemptAt) : null,
          gaveUp: row.status === "failed" && row.attempts >= maxAttempts,
        })),
        page,
        pageSize,
        total: totals[0]?.n ?? 0,
        counts,
        retryable: retryable[0]?.n ?? 0,
      };
    },
    deps.database ?? db(),
  );
}

/* ---------- retry ---------- */

export const retryReminderEmailsSchema = z.strictObject({
  invoiceId: z.string().max(64).optional(),
});

/**
 * `retryReminderEmails` (`billing.invoice`): puts the invoice's (or, without an id, the
 * organisation's in-scope) `failed` reminder emails under `MAIL_MAX_ATTEMPTS` back in the queue,
 * never a `bounced` one, enqueues one dispatch job when any moved, and writes one audit row with
 * the count on every call.
 */
export async function retryReminderEmails(
  ctx: AuthzCtx,
  rawInput: z.input<typeof retryReminderEmailsSchema> = {},
  deps: CommunicationsDeps = {},
): Promise<{ requeued: number }> {
  const { invoiceId } = retryReminderEmailsSchema.parse(rawInput);
  const scope = staffScope(ctx, "billing.invoice");
  const maxAttempts = maxAttemptsOf(deps);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if (invoiceId !== undefined) {
        if (!UUID.test(invoiceId)) throw new AppError("NOT_FOUND", "We couldn't find that.");
        await loadInvoice(tx, ctx, "billing.invoice", invoiceId);
      }
      const { rows } = await tx.execute<{ n: number }>(sql`
        with requeued as (
          update email_deliveries d
             set status = 'queued', locked_until = null, updated_at = ${now}::timestamptz
            from invoices i
           where i.id = d.source_id and i.org_id = d.org_id
             and d.org_id = ${ctx.orgId}::uuid and d.source_type = 'invoice'
             and d.kind = 'dues_reminder' and d.status = 'failed' and d.attempts < ${maxAttempts}
             and (${invoiceId ?? null}::uuid is null or i.id = ${invoiceId ?? null}::uuid)
             and ${scope}
          returning d.id)
        select count(*)::int as n from requeued`);
      const requeued = rows[0]?.n ?? 0;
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
        action: "reminders.emails_retried",
        entity: invoiceId
          ? { type: "invoice", id: invoiceId }
          : { type: "organization", id: ctx.orgId },
        after: { requeued },
      });
      return { requeued };
    },
    deps.database ?? db(),
  );
}
