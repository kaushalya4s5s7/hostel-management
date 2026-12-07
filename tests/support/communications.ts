import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { CommunicationsDeps } from "@/server/communications/common";
import { DUES_REMINDERS_JOB, handleDuesReminders } from "@/server/communications/reminders";
import { memberships, user } from "@/server/db/schema";
import { enqueue } from "@/server/jobs/queue";
import { withTenant } from "@/server/db/tenant";
import { database, next, run, type Org } from "./inventory";
import { newResident, newResidentAccount } from "./maintenance";

/**
 * Setup shared by the communications tests: the service deps (test pool, the spec's limits),
 * residents in every state the audience rule distinguishes, and readers of the tables as the
 * database holds them.
 */
export const commsDeps: CommunicationsDeps = {
  database,
  limits: {
    PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    ANNOUNCEMENT_MAX_RECIPIENTS: 20000,
    ANNOUNCEMENTS_PER_DAY: 20,
    ANNOUNCEMENT_EMAIL_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 5,
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
    // communications part 2
    JOB_MAX_ATTEMPTS: 5,
    DUES_REMINDER_OFFSETS: [-3, 0, 3],
    ANNOUNCEMENT_SCHEDULE_MAX_DAYS: 30,
  },
};

export interface TestResident {
  residentId: string;
  /** Null for a resident without a portal account. */
  userId: string | null;
  membershipId: string | null;
}

/**
 * A resident record: with or without a portal account, in a status, with a preferred property
 * and optionally an active stay in another one.
 */
export async function addResident(
  org: Org,
  options: {
    account?: boolean;
    status?: "prospect" | "active" | "notice" | "checked_out";
    preferred?: string | null;
    stay?: { propertyId: string; bedId: string };
    name?: string;
  } = {},
): Promise<TestResident> {
  const { account = true, status = "active", preferred = null, stay, name } = options;
  let result: TestResident;
  if (account) {
    const created = await newResidentAccount(org, preferred, name ?? `Resident ${next()}`);
    result = {
      residentId: created.residentId,
      userId: created.userId,
      membershipId: created.membershipId,
    };
  } else {
    const phone = `+91988${String(next()).padStart(7, "0")}`;
    result = {
      residentId: await newResident(org, phone, preferred ?? undefined, name),
      userId: null,
      membershipId: null,
    };
  }
  await withTenant(
    { orgId: org.orgId },
    async (tx) => {
      await tx.execute(
        sql`update residents set status = ${status} where id = ${result.residentId}`,
      );
      if (stay) {
        await tx.execute(sql`
          insert into stays (org_id, property_id, resident_id, bed_id, kind, status, period,
                             monthly_rate_paise, deposit_paise, billing_cycle)
          values (${org.orgId}, ${stay.propertyId}, ${result.residentId}, ${stay.bedId}, 'stay',
                  'active', '[2026-12-01,)'::daterange, 100000, 200000, 'monthly')`);
      }
    },
    database,
  );
  return result;
}

/** A fresh idempotency key. */
export const key = () => randomUUID();

/** Rows of `table` in an organisation, counted as the database holds them. */
export async function countRows(orgId: string, table: string, where = sql`true`): Promise<number> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.raw(table)} where org_id = ${orgId} and ${where}`,
      ),
    database,
  );
  return rows[0]!.n;
}

export type NotificationRow = {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  announcement_id: string | null;
  read_at: Date | string | null;
  dedup_key: string;
};

/** Notifications of an organisation, optionally of one announcement or one user. */
export async function notificationsOf(
  orgId: string,
  filter: { announcementId?: string; userId?: string } = {},
): Promise<NotificationRow[]> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<NotificationRow>(
        sql`select id, user_id, kind, title, body, link, announcement_id, read_at, dedup_key
              from notifications
             where org_id = ${orgId}
               and (${filter.announcementId ?? null}::uuid is null
                    or announcement_id = ${filter.announcementId ?? null}::uuid)
               and (${filter.userId ?? null}::text is null or user_id = ${filter.userId ?? null})
             order by created_at, id`,
      ),
    database,
  );
  return rows;
}

/** A unique label for titles and names within one test run. */
export const label = (prefix: string) => `${prefix} ${run} ${next()}`;

/* ===== communications part 2 (appended) ===== */

export type DeliveryRow = {
  id: string;
  user_id: string;
  source_type: string;
  source_id: string;
  to_masked: string;
  status: string;
  kind: string;
  attempts: number;
  provider_message_id: string | null;
  error_code: string | null;
  dedup_key: string;
  last_attempt_at: Date | string | null;
};

/** Email deliveries of an organisation (optionally of one source), as the database holds them. */
export async function deliveriesOf(orgId: string, sourceId?: string): Promise<DeliveryRow[]> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<DeliveryRow>(sql`
        select id, user_id, source_type, source_id, to_masked, status, kind, attempts,
               provider_message_id, error_code, dedup_key, last_attempt_at
          from email_deliveries
         where org_id = ${orgId} and (${sourceId ?? null}::uuid is null or source_id = ${sourceId ?? null}::uuid)
         order by created_at, id`),
    database,
  );
  return rows;
}

export type JobRow = {
  id: string;
  type: string;
  status: string;
  attempts: number;
  run_after: Date | string;
  dedup_key: string | null;
  payload: Record<string, unknown>;
  last_error: string | null;
};

/** Jobs of an organisation, optionally of one type, oldest first. */
export async function jobsOf(orgId: string, type?: string): Promise<JobRow[]> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<JobRow>(sql`
        select id, type, status, attempts, run_after, dedup_key, payload, last_error
          from jobs
         where org_id = ${orgId} and (${type ?? null}::text is null or type = ${type ?? null})
         order by created_at, id`),
    database,
  );
  return rows;
}

/** `count` warden users on every property, one statement each (bulk, not one by one). */
export async function addWardens(org: Org, count: number) {
  const tag = `${run}-${next()}`;
  const users = Array.from({ length: count }, (_, i) => ({
    id: `mail-${tag}-${i}`,
    name: `Mail ${i}`,
    email: `mail-${tag}-${i}@mailtest.example`,
    emailVerified: true,
  }));
  await database.insert(user).values(users);
  await withTenant(
    { orgId: org.orgId },
    (tx) =>
      tx.insert(memberships).values(
        users.map((u) => ({
          orgId: org.orgId,
          userId: u.id,
          role: "warden" as const,
          allProperties: true,
        })),
      ),
    database,
  );
  return users;
}

export interface NewInvoice {
  propertyId: string;
  residentId: string;
  kind?: "cycle" | "adhoc" | "deposit" | "adjustment";
  dueDate: string;
  totalPaise?: number;
  status?: "issued" | "partially_paid" | "paid" | "void";
  /** For an adjustment: the invoice it adjusts (its total is then usually negative). */
  adjustsInvoiceId?: string;
  /** Required for a void invoice: who voided it (an existing user). */
  voidedBy?: string;
}

/**
 * An invoice with one line, written straight into the tables the way billing leaves it (the
 * reminder tests need exact due dates, kinds and statuses, which billing's services don't offer).
 */
export async function insertInvoice(org: { orgId: string }, input: NewInvoice): Promise<string> {
  const kind = input.kind ?? "cycle";
  const total = input.totalPaise ?? 100_000;
  const status = input.status ?? "issued";
  const number = `T-${run}-${next()}`;
  return withTenant(
    org,
    async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into invoices (org_id, property_id, resident_id, number, kind, period_start,
                              issue_date, due_date, status, total_paise, snapshot,
                              adjusts_invoice_id, adjustment_reason, voided_at, voided_by, void_reason)
        values (${org.orgId}, ${input.propertyId}, ${input.residentId}, ${number}, ${kind},
                ${kind === "cycle" ? input.dueDate : null}::date, ${input.dueDate}::date,
                ${input.dueDate}::date, ${status}, ${total}, '{}'::jsonb,
                ${input.adjustsInvoiceId ?? null}::uuid,
                ${kind === "adjustment" ? "manual" : null},
                ${status === "void" ? new Date() : null}::timestamptz,
                ${status === "void" ? (input.voidedBy ?? null) : null},
                ${status === "void" ? "test" : null})
        returning id`);
      const id = rows[0]!.id;
      await tx.execute(sql`
        insert into invoice_lines (org_id, invoice_id, kind, description, amount_paise, position)
        values (${org.orgId}, ${id}::uuid, ${kind === "adjustment" ? "adjustment" : "fee"}, 'Test line',
                ${total}, 1)`);
      return id;
    },
    database,
  );
}

/** Notifications of a kind in an organisation, with the invoice a reminder is about. */
export async function remindersOf(orgId: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{
        id: string;
        user_id: string;
        title: string;
        body: string | null;
        link: string | null;
        dedup_key: string;
      }>(sql`
        select id, user_id, title, body, link, dedup_key from notifications
         where org_id = ${orgId} and kind = 'dues_reminder' order by dedup_key, user_id`),
    database,
  );
  return rows;
}

export const REMINDER_LIMITS = {
  DUES_REMINDER_OFFSETS: [-3, 0, 3],
  DUES_REMINDER_HOUR_UTC: 4,
  DUES_REMINDER_CATCH_UP_DAYS: 2,
  DUES_REMINDER_CHUNK: 500,
  MAIL_DISPATCH_BATCH: 30,
  MAIL_MAX_PER_SECOND: 1000,
  MAIL_MAX_ATTEMPTS: 5,
  JOB_MAX_ATTEMPTS: 5,
  GRACE_DAYS: 7,
};

/**
 * One direct call of the reminder sweep handler on a real job row (no daily seam, no dispatch
 * job run). Pass `jobId` to continue a sweep; `deadline: 0` ends it after one chunk.
 */
export async function sweepOnce(
  org: { orgId: string },
  clock: { now(): Date },
  options: { jobId?: string; limits?: Partial<typeof REMINDER_LIMITS>; deadline?: number } = {},
) {
  const jobId =
    options.jobId ??
    (await withTenant(
      org,
      (tx) =>
        enqueue(tx, {
          orgId: org.orgId,
          type: DUES_REMINDERS_JOB,
          dedupKey: `test:${randomUUID()}`,
          maxAttempts: 5,
        }),
      database,
    ));
  const payload = await withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ payload: Record<string, string> }>(
          sql`select payload from jobs where id = ${jobId}::uuid`,
        )
      ).rows[0]!.payload,
    database,
  );
  const result = await withTenant(
    org,
    (tx) =>
      handleDuesReminders(
        tx,
        { id: jobId, orgId: org.orgId, type: DUES_REMINDERS_JOB, payload, attempts: 0 },
        {
          clock,
          deadline: options.deadline ?? Date.now() + 60_000,
          services: { limits: { ...REMINDER_LIMITS, ...options.limits } },
        },
      ),
    database,
  );
  return { ...result, jobId };
}
