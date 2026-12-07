import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { getAnnouncement, listAnnouncements } from "@/server/communications/announcements";
import { seedDemoCommunications } from "@/server/communications/demo";
import { deliverySummary, listFailures } from "@/server/communications/deliveries";
import { listInbox, unreadCount } from "@/server/communications/inbox";
import { listPreferences } from "@/server/communications/preferences";
import { listReminderFailures } from "@/server/communications/reminder-log";
import { listScheduledAnnouncements } from "@/server/communications/scheduled";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { resolveCtx, resolvePortalCtx, type SessionUser } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { insertInvoice } from "../support/communications";

/**
 * The demo announcements (communications-05, AC13), against the real database as app_rw: after
 * the seed the demo organisation has three announcements (one to residents, one urgent to every
 * role, one to staff), notifications with some read and some unread, deliveries `sent`,
 * `skipped` and one `failed`, and the demo resident's announcement email off; seeding twice
 * changes nothing.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const site: DemoSite = {
  name: `Demo Comms ${run}`,
  slug: `demo-comms-${run}`,
  emailDomain: `demo-comms-${run}.example`,
};
const deps = {
  database,
  limits: {
    PAGE_SIZE: 50,
    MAX_PAGE_SIZE: 100,
    ANNOUNCEMENT_EMAIL_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 5,
    // communications part 2
    JOB_MAX_ATTEMPTS: 5,
    DUES_REMINDER_OFFSETS: [-3, 0, 3],
    ANNOUNCEMENT_SCHEDULE_MAX_DAYS: 30,
  },
};

async function seed() {
  const demo = await seedDemo(database, site);
  const account = (role: string) => demo.accounts.find((a) => a.role === role)!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: account("resident").userId,
    residentEmail: account("resident").email,
    emailDomain: site.emailDomain,
  });
  const result = await seedDemoCommunications(database, {
    orgId: demo.orgId,
    accounts: demo.accounts,
  });
  return { demo, account, result };
}

const session = (userId: string, email: string): SessionUser => ({
  sessionId: `s-${userId}`,
  userId,
  name: userId,
  email,
  emailVerified: true,
  twoFactorEnabled: true,
  activeMembershipId: null,
});

/** Everything the seed writes, as a content fingerprint. */
async function snapshot(orgId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const rows = async (query: ReturnType<typeof sql>) =>
        (await tx.execute<Record<string, string | number | null>>(query)).rows;
      return {
        announcements: await rows(
          sql`select idempotency_key, recipient_count, created_at::text as created_at
                from announcements where org_id = ${orgId} order by idempotency_key`,
        ),
        notifications: await rows(
          sql`select user_id, dedup_key, read_at::text as read_at from notifications
               where org_id = ${orgId} order by user_id, dedup_key`,
        ),
        deliveries: await rows(
          sql`select dedup_key, status, attempts, error_code, updated_at::text as updated_at
                from email_deliveries where org_id = ${orgId} order by dedup_key`,
        ),
        preferences: await rows(
          sql`select user_id, kind, channel, enabled from notification_preferences
               where org_id = ${orgId} order by user_id, kind, channel`,
        ),
        audit: await rows(
          sql`select count(*)::int as n from audit_log where org_id = ${orgId}
               and (action like 'announcement.%' or action like 'notification.%')`,
        ),
      };
    },
    database,
  );
}

describe("demo communications seed (AC13)", () => {
  // AC13
  it("creates three announcements: to residents, urgent to every role, and to staff", async () => {
    const { demo, account, result } = await seed();
    expect(result).toEqual({ announcementsCreated: 3 });
    const owner = await resolveCtx(
      database,
      session(account("owner").userId, account("owner").email),
      site.slug,
    );
    if (owner.status !== "ok") throw new Error("no owner context");
    const list = await listAnnouncements(owner.ctx, {}, deps);
    expect(list.total).toBe(3);
    const byTitle = (needle: string) => list.announcements.find((a) => a.title.includes(needle))!;
    expect(byTitle("Water supply").roles).toEqual(["resident"]);
    expect(byTitle("Fire drill")).toMatchObject({ urgent: true });
    expect(byTitle("Fire drill").roles).toHaveLength(6);
    expect(byTitle("staff meeting").roles).toEqual([
      "owner",
      "admin",
      "warden",
      "accountant",
      "maintenance",
    ]);
    // The seed writes no per-row audit.
    expect((await snapshot(demo.orgId)).audit[0]).toEqual({ n: 0 });
  });

  // AC13
  it("leaves unread items in the demo resident's and the demo warden's inboxes, and some read", async () => {
    const { account } = await seed();
    const resident = await resolvePortalCtx(
      database,
      session(account("resident").userId, account("resident").email),
    );
    if (resident.status !== "ok") throw new Error("no portal context");
    const residentInbox = await listInbox(resident.ctx, {}, deps);
    // The water notice is read, the urgent fire drill is not.
    expect(residentInbox.items.map((i) => [i.title.slice(0, 10), i.read])).toEqual(
      expect.arrayContaining([
        ["Fire drill", false],
        ["Water supp", true],
      ]),
    );
    expect(await unreadCount(resident.ctx, deps)).toBeGreaterThan(0);

    const warden = await resolveCtx(
      database,
      session(account("warden").userId, account("warden").email),
      site.slug,
    );
    if (warden.status !== "ok") throw new Error("no warden context");
    expect(await unreadCount(warden.ctx, deps)).toBeGreaterThan(0);
    const wardenInbox = await listInbox(warden.ctx, {}, deps);
    expect(wardenInbox.items.length).toBeGreaterThanOrEqual(2);
    const owner = await resolveCtx(
      database,
      session(account("owner").userId, account("owner").email),
      site.slug,
    );
    if (owner.status !== "ok") throw new Error("no owner context");
    expect((await listInbox(owner.ctx, {}, deps)).items.some((i) => i.read)).toBe(true);
  });

  // AC13
  it("has deliveries sent, skipped and one failed with MAIL_REJECTED, visible in the log", async () => {
    const { account } = await seed();
    const owner = await resolveCtx(
      database,
      session(account("owner").userId, account("owner").email),
      site.slug,
    );
    if (owner.status !== "ok") throw new Error("no owner context");
    const list = await listAnnouncements(owner.ctx, {}, deps);
    const summaries = await Promise.all(
      list.announcements.map((a) => deliverySummary(owner.ctx, { announcementId: a.id }, deps)),
    );
    expect(summaries.reduce((n, s) => n + s.sent, 0)).toBeGreaterThan(0);
    expect(summaries.reduce((n, s) => n + s.skipped, 0)).toBeGreaterThan(0);
    expect(summaries.reduce((n, s) => n + s.failed, 0)).toBe(1);
    expect(summaries.reduce((n, s) => n + s.queued, 0)).toBe(0);

    const staffMeeting = list.announcements.find((a) => a.title.includes("staff meeting"))!;
    expect(staffMeeting.emailFailures).toBe(1);
    const failures = await listFailures(owner.ctx, { announcementId: staffMeeting.id }, deps);
    expect(failures.failures).toHaveLength(1);
    expect(failures.failures[0]).toMatchObject({ errorCode: "MAIL_REJECTED", attempts: 1 });
    expect(failures.failures[0]!.toMasked).toMatch(/^a•••@/);
    const detail = await getAnnouncement(owner.ctx, { announcementId: staffMeeting.id }, deps);
    expect(detail.recipients).toBe(5);
  });

  // AC13
  it("has the demo resident's announcement email turned off", async () => {
    const { account } = await seed();
    const resident = await resolvePortalCtx(
      database,
      session(account("resident").userId, account("resident").email),
    );
    if (resident.status !== "ok") throw new Error("no portal context");
    const preferences = await listPreferences(resident.ctx, deps);
    expect(
      preferences
        .find((row) => row.kind === "announcement")!
        .channels.find((c) => c.channel === "email"),
    ).toMatchObject({ enabled: false });
  });

  // AC13
  it("changes nothing when seeded again", async () => {
    const { demo } = await seed();
    const before = await snapshot(demo.orgId);
    const again = await seed();
    expect(again.result).toEqual({ announcementsCreated: 0 });
    expect(await snapshot(demo.orgId)).toEqual(before);
  });
});

// communications part 2
describe("demo reminders and a scheduled announcement (AC16)", () => {
  const part2: DemoSite = {
    name: `Demo Comms2 ${run}`,
    slug: `demo-comms2-${run}`,
    emailDomain: `demo-comms2-${run}.example`,
  };

  async function seedWithInvoice() {
    const demo = await seedDemo(database, part2);
    const account = (role: string) => demo.accounts.find((a) => a.role === role)!;
    await seedDemoResidents(database, {
      orgId: demo.orgId,
      residentUserId: account("resident").userId,
      residentEmail: account("resident").email,
      emailDomain: part2.emailDomain,
    });
    const found = await withTenant(
      { orgId: demo.orgId },
      async (tx) =>
        (
          await tx.execute<{ id: string; property_id: string; resident_id: string }>(sql`
            select p.id as property_id, r.id as resident_id, (select id from invoices limit 1) as id
              from residents r join properties p on p.org_id = r.org_id
             where r.user_id = ${account("resident").userId} limit 1`)
        ).rows[0]!,
      database,
    );
    const hasInvoice = await withTenant(
      { orgId: demo.orgId },
      async (tx) =>
        (
          await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from invoices where resident_id = ${found.resident_id}::uuid`,
          )
        ).rows[0]!.n,
      database,
    );
    if (!hasInvoice) {
      await insertInvoice(
        { orgId: demo.orgId },
        {
          propertyId: found.property_id,
          residentId: found.resident_id,
          kind: "cycle",
          dueDate: "2099-01-10",
        },
      );
    }
    await seedDemoCommunications(database, { orgId: demo.orgId, accounts: demo.accounts });
    return { demo, account };
  }

  // AC16
  it("has an unread due-soon reminder with a sent email, a failed reminder email and a scheduled announcement", async () => {
    const { demo, account } = await seedWithInvoice();
    const resident = await resolvePortalCtx(
      database,
      session(account("resident").userId, account("resident").email),
    );
    if (resident.status !== "ok") throw new Error("no portal context");
    const inbox = await listInbox(resident.ctx, {}, deps);
    expect(inbox.items.find((i) => i.title === "A payment is due soon")).toMatchObject({
      read: false,
    });
    const owner = await resolveCtx(
      database,
      session(account("owner").userId, account("owner").email),
      part2.slug,
    );
    if (owner.status !== "ok") throw new Error("no owner context");
    const failures = await listReminderFailures(owner.ctx, {}, deps);
    expect(failures.failures).toHaveLength(1);
    expect(failures.failures[0]).toMatchObject({ errorCode: "MAIL_REJECTED", stage: 0 });
    expect(failures.counts.sent).toBe(1);
    const scheduled = await listScheduledAnnouncements(owner.ctx, {}, deps);
    expect(scheduled.scheduled).toHaveLength(1);
    expect(scheduled.scheduled[0]).toMatchObject({ status: "scheduled", roles: ["resident"] });
    const days = (scheduled.scheduled[0]!.publishAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(demo.orgId).toBeTruthy();
  });

  // AC16
  it("changes nothing when seeded again", async () => {
    const { demo, account } = await seedWithInvoice();
    const count = async () =>
      withTenant(
        { orgId: demo.orgId },
        async (tx) =>
          (
            await tx.execute<Record<string, number>>(sql`
              select (select count(*) from notifications)::int as n,
                     (select count(*) from email_deliveries)::int as d,
                     (select count(*) from scheduled_announcements)::int as s,
                     (select count(*) from jobs)::int as j`)
          ).rows[0]!,
        database,
      );
    const before = await count();
    await seedDemoCommunications(database, { orgId: demo.orgId, accounts: demo.accounts });
    expect(await count()).toEqual(before);
    expect(account("resident").userId).toBeTruthy();
  });
});
