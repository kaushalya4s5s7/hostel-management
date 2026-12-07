import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { OrgRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import { audienceSql, countAudience } from "./audience-sql";
import type { Transaction } from "../db/tenant";
import { enqueue } from "../jobs/queue";
import { queueAnnouncementEmails } from "./queue";

/*
 * Demo data for communications (spec communications "Demo", AC13): three announcements on the
 * demo property (one to the residents, one urgent to every role, one to staff), notifications for
 * the demo accounts with some read, email deliveries `sent`, `skipped` and one `failed`
 * (`MAIL_REJECTED`), and the demo resident's announcement email turned off. Direct inserts under
 * `withTenant`, as app_rw under RLS (no bypass), like `seedDemoMaintenance`. Idempotent: every
 * announcement carries a fixed idempotency key and what exists is left alone, so a second run
 * changes nothing. No per-row audit rows (the run is recorded once by `demo.seeded`).
 */

export interface DemoCommunicationsSite {
  orgId: string;
  accounts: readonly { role: OrgRole; userId: string }[];
}

export interface DemoCommunicationsResult {
  announcementsCreated: number;
}

const key = (n: number) => `00000000-0000-4000-8000-00000000e${String(n).padStart(3, "0")}`;
const DAY = 24 * 60 * 60 * 1000;

interface DemoAnnouncement {
  key: string;
  title: string;
  body: string;
  urgent: boolean;
  roles: OrgRole[];
  by: OrgRole;
  daysAgo: number;
  /** Notifications of these roles are already read. */
  readBy: OrgRole[];
  /** This role's email failed with MAIL_REJECTED. */
  failedFor?: OrgRole;
}

const STAFF: OrgRole[] = ["owner", "admin", "warden", "accountant", "maintenance"];

const ANNOUNCEMENTS: DemoAnnouncement[] = [
  {
    key: key(1),
    title: "Water supply off on Saturday, 10 am to 2 pm",
    body: "The water tank will be cleaned on Saturday between 10 am and 2 pm.\nPlease store water for the morning. Thank you for your patience.",
    urgent: false,
    roles: ["resident"],
    by: "admin",
    daysAgo: 5,
    readBy: ["resident"],
  },
  {
    key: key(2),
    title: "Fire drill today at 5 pm",
    body: "There is a fire drill today at 5 pm. Please leave your room when the bell rings and gather at the front gate.",
    urgent: true,
    roles: ["owner", "admin", "warden", "accountant", "maintenance", "resident"],
    by: "owner",
    daysAgo: 1,
    readBy: ["owner", "admin"],
  },
  {
    key: key(3),
    title: "Monthly staff meeting on Friday",
    body: "The monthly staff meeting is on Friday at 4 pm in the office. Please bring your open items.",
    urgent: false,
    roles: STAFF,
    by: "warden",
    daysAgo: 2,
    readBy: ["owner", "admin", "accountant"],
    failedFor: "accountant",
  },
];

export async function seedDemoCommunications(
  database: Database,
  site: DemoCommunicationsSite,
): Promise<DemoCommunicationsResult> {
  const { orgId } = site;
  const userOf = (role: OrgRole) => site.accounts.find((account) => account.role === role)?.userId;
  return withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      const residentUser = userOf("resident");
      if (!property || !residentUser) return { announcementsCreated: 0 };

      // The demo resident turned announcement emails off (so their email is `skipped`).
      await tx.execute(sql`
        insert into notification_preferences (org_id, user_id, kind, channel, enabled)
        values (${orgId}::uuid, ${residentUser}, 'announcement', 'email', false)
        on conflict (user_id, org_id, kind, channel) do nothing`);

      const now = Date.now();
      let announcementsCreated = 0;
      for (const demo of ANNOUNCEMENTS) {
        const publisher = userOf(demo.by);
        if (!publisher) continue;
        const { rows: present } = await tx.execute<{ id: string }>(
          sql`select id from announcements
               where org_id = ${orgId}::uuid and idempotency_key = ${demo.key}::uuid`,
        );
        if (present[0]) continue;

        const at = new Date(now - demo.daysAgo * DAY);
        const audience = { propertyIds: [property.id], roles: demo.roles };
        const counts = await countAudience(tx, orgId, audience);
        const { rows } = await tx.execute<{ id: string }>(sql`
          insert into announcements
            (org_id, title, body, urgent, audience_roles, published_by_user_id, published_by_role,
             staff_count, resident_count, recipient_count, idempotency_key, created_at)
          values (${orgId}::uuid, ${demo.title}, ${demo.body}, ${demo.urgent},
                  ${sql.raw(`array[${demo.roles.map((role) => `'${role}'`).join(", ")}]::text[]`)},
                  ${publisher}, ${demo.by}, ${counts.staff}, ${counts.residents}, ${counts.total},
                  ${demo.key}::uuid, ${at}::timestamptz)
          returning id`);
        const id = rows[0]!.id;
        await tx.execute(sql`
          insert into announcement_properties (org_id, announcement_id, property_id)
          values (${orgId}::uuid, ${id}::uuid, ${property.id}::uuid)`);
        await tx.execute(sql`
          insert into notifications (org_id, user_id, kind, title, announcement_id, dedup_key, created_at)
          select ${orgId}::uuid, a.user_id,
                 ${demo.urgent ? "announcement_urgent" : "announcement"}, ${demo.title},
                 ${id}::uuid, ${`announcement:${id}`}, ${at}::timestamptz
            from (${audienceSql(orgId, audience.propertyIds, audience.roles)}) a
          on conflict (org_id, user_id, dedup_key) do nothing`);
        const readUsers = demo.readBy.map(userOf).filter((u): u is string => Boolean(u));
        if (readUsers.length > 0) {
          await tx.execute(sql`
            update notifications set read_at = ${new Date(at.getTime() + 3_600_000)}::timestamptz
             where org_id = ${orgId}::uuid and announcement_id = ${id}::uuid and read_at is null
               and user_id in (${sql.join(
                 readUsers.map((u) => sql`${u}`),
                 sql`, `,
               )})`);
        }

        // The delivery log: queued (or skipped for an opt-out) as at publish, then sent, with one
        // failure. Demo mail is captured, so the provider id is `captured`.
        await queueAnnouncementEmails(tx, {
          orgId,
          announcementId: id,
          urgent: demo.urgent,
          propertyIds: audience.propertyIds,
          roles: audience.roles,
          now: at,
        });
        const failedUser = demo.failedFor ? userOf(demo.failedFor) : undefined;
        await tx.execute(sql`
          update email_deliveries
             set status = 'sent', attempts = 1, sent_at = ${at}::timestamptz,
                 last_attempt_at = ${at}::timestamptz, provider_message_id = 'captured',
                 updated_at = ${at}::timestamptz
           where org_id = ${orgId}::uuid and source_type = 'announcement'
             and source_id = ${id}::uuid and status = 'queued'
             and user_id <> ${failedUser ?? ""}`);
        if (failedUser) {
          await tx.execute(sql`
            update email_deliveries
               set status = 'failed', attempts = 1, error_code = 'MAIL_REJECTED',
                   last_attempt_at = ${at}::timestamptz, updated_at = ${at}::timestamptz
             where org_id = ${orgId}::uuid and source_type = 'announcement'
               and source_id = ${id}::uuid and status = 'queued' and user_id = ${failedUser}`);
        }
        announcementsCreated += 1;
      }
      await seedDemoReminders(tx, orgId, residentUser);
      await seedDemoScheduled(tx, orgId, property.id, userOf("admin"));
      return { announcementsCreated };
    },
    database,
  );
}

const SCHEDULED_KEY = "00000000-0000-4000-8000-00000000e100";

/**
 * The demo resident's reminders (communications part 2, AC16): on one of their issued invoices a
 * "due soon" reminder, unread in the inbox with a `sent` email, and a "due today" one whose email
 * `failed` (`MAIL_REJECTED`), so the failures page has a row. Nothing when they have no issued
 * invoice (billing's demo seeds them). The dedup keys are the sweep's own, so a real sweep adds
 * nothing for these stages and a second seed changes nothing.
 */
async function seedDemoReminders(tx: Transaction, orgId: string, residentUser: string) {
  const { rows } = await tx.execute<{ id: string; dueDate: string }>(sql`
    select i.id, i.due_date::text as "dueDate"
      from invoices i join residents r on r.id = i.resident_id and r.org_id = i.org_id
     where i.org_id = ${orgId}::uuid and r.user_id = ${residentUser}
       and i.kind in ('cycle', 'adhoc', 'deposit') and i.status = 'issued'
     order by i.due_date desc, i.id limit 1`);
  const invoice = rows[0];
  if (!invoice) return;
  const now = new Date();
  const soon = new Date(now.getTime() - 2 * DAY);
  const today = new Date(now.getTime() - DAY);
  const stages = [
    { stage: -3, title: "A payment is due soon", at: soon, status: "sent" },
    { stage: 0, title: "A payment is due today", at: today, status: "failed" },
  ] as const;
  for (const { stage, title, at, status } of stages) {
    await tx.execute(sql`
      insert into notifications (org_id, user_id, kind, title, link, dedup_key, created_at)
      values (${orgId}::uuid, ${residentUser}, 'dues_reminder', ${title},
              ${`/portal/invoices/${invoice.id}`}, ${`reminder:${invoice.id}:${stage}`},
              ${at}::timestamptz)
      on conflict (org_id, user_id, dedup_key) do nothing`);
    await tx.execute(sql`
      insert into email_deliveries
        (org_id, source_type, source_id, user_id, to_masked, kind, status, attempts, error_code,
         provider_message_id, sent_at, last_attempt_at, dedup_key, created_at, updated_at)
      select ${orgId}::uuid, 'invoice', ${invoice.id}::uuid, u.id,
             left(u.email, 1) || '•••@' || split_part(u.email, '@', 2), 'dues_reminder',
             ${status}, 1, ${status === "failed" ? "MAIL_REJECTED" : null},
             ${status === "sent" ? "captured" : null},
             ${status === "sent" ? at : null}::timestamptz, ${at}::timestamptz,
             ${`reminder:${invoice.id}:${stage}:${residentUser}:email`},
             ${at}::timestamptz, ${at}::timestamptz
        from "user" u where u.id = ${residentUser}
      on conflict (org_id, dedup_key) do nothing`);
  }
}

/** One announcement scheduled a week ahead, so the Scheduled list is not empty in the demo. */
async function seedDemoScheduled(
  tx: Transaction,
  orgId: string,
  propertyId: string,
  publisher: string | undefined,
) {
  if (!publisher) return;
  const { rows: present } = await tx.execute<{ id: string }>(
    sql`select id from scheduled_announcements
         where org_id = ${orgId}::uuid and idempotency_key = ${SCHEDULED_KEY}`,
  );
  if (present[0]) return;
  const publishAt = new Date(Date.now() + 7 * DAY);
  const { rows } = await tx.execute<{ id: string }>(sql`
    insert into scheduled_announcements
      (org_id, property_ids, audience_roles, title, body, urgent, publish_at, created_by_user_id,
       created_by_role, idempotency_key)
    values (${orgId}::uuid, array[${propertyId}::uuid], array['resident']::text[],
            'Rooftop cleaning next week',
            'The rooftop will be closed for cleaning next Sunday from 9 am to noon.', false,
            ${publishAt}::timestamptz, ${publisher}, 'admin', ${SCHEDULED_KEY})
    returning id`);
  const id = rows[0]!.id;
  await enqueue(tx, {
    orgId,
    type: "communications.publish_scheduled",
    payload: { scheduledAnnouncementId: id },
    dedupKey: `scheduled_announcement:${id}`,
    runAfter: publishAt,
    maxAttempts: 5,
  });
}
