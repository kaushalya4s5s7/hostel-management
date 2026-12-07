import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { publishAnnouncement } from "@/server/communications/announcements";
import { listPreferences, setNotificationPreference } from "@/server/communications/preferences";
import { EMAIL_DISPATCH_JOB } from "@/server/communications/dispatch";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import type { JobServices } from "@/server/jobs/registry";
import type { MailMessage, MailResult } from "@/server/mail";
import { codeOf, database, newStaff, pool, setSubscription } from "../support/inventory";
import {
  commsDeps,
  countRows,
  deliveriesOf,
  insertInvoice,
  jobsOf,
  remindersOf,
  sweepOnce,
} from "../support/communications";
import { newResidentAccount, newSite, type Site } from "../support/maintenance";

/**
 * Consent for dues reminders (communications-part-2-03, AC7): reminder email is optional and on
 * by default, the in-app reminder is essential, the choice is per organisation.
 */
afterAll(() => pool.end());

const D = "2027-02-10";
const LIMITS = {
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

function recorder() {
  const sent: MailMessage[] = [];
  const deliverMail = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    sent.push(message);
    return { ok: true, providerMessageId: `msg-${sent.length}` };
  });
  const services: JobServices = { limits: LIMITS, deliverMail, baseUrl: "http://127.0.0.1:3000" };
  return { sent, services };
}

const runner = (site: Site, clock: FakeClock, services: JobServices) =>
  runJobs({
    budgetMs: 60_000,
    orgId: site.org.orgId,
    clock,
    database,
    limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
    services,
  });

async function owedSite(label: string) {
  const site = await newSite(label);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  const resident = await newResidentAccount(site.org, site.p1, "Priya Nair");
  const invoiceId = await insertInvoice(site.org, {
    propertyId: site.p1,
    residentId: resident.residentId,
    kind: "adhoc",
    dueDate: D,
  });
  return { site, resident, invoiceId };
}

const optOut = (ctx: Parameters<typeof setNotificationPreference>[0]) =>
  setNotificationPreference(
    ctx,
    { kind: "dues_reminder", channel: "email", enabled: false },
    commsDeps,
  );

describe("reminder email is optional and on by default (AC7)", () => {
  // AC7
  it("is listed with email optional and on, in-app essential", async () => {
    const { resident } = await owedSite("cons1");
    const rows = await listPreferences(resident.ctx, commsDeps);
    expect(rows.find((r) => r.kind === "dues_reminder")).toMatchObject({
      label: "Dues reminders",
      description: "Before, on and after a due date.",
      channels: [
        { channel: "in_app", rule: "essential", enabled: true },
        { channel: "email", rule: "optional", enabled: true },
      ],
    });
  });

  // AC7
  it("turned off: the next sweep writes the in-app reminder and a skipped delivery, and no mail", async () => {
    const { site, resident, invoiceId } = await owedSite("cons2");
    const change = await optOut(resident.ctx);
    expect(change).toMatchObject({ changed: true, enabled: false });
    expect(
      await countRows(site.org.orgId, "audit_log", sql`action = 'notification.preference_changed'`),
    ).toBe(1);

    const { sent, services } = recorder();
    await runner(site, fakeClock(`${D}T04:00:00Z`), services);
    expect((await remindersOf(site.org.orgId)).map((r) => r.dedup_key)).toEqual([
      `reminder:${invoiceId}:0`,
    ]);
    const [delivery] = await deliveriesOf(site.org.orgId);
    expect(delivery).toMatchObject({
      source_id: invoiceId,
      status: "skipped",
      error_code: "OPTED_OUT",
      attempts: 0,
    });
    expect(sent).toHaveLength(0);
    // Nothing was queued, so the sweep enqueued no dispatch job.
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(0);
  });

  // AC7
  it("a reminder queued before the opt-out is skipped at send time", async () => {
    const { site, resident } = await owedSite("cons3");
    const clock = fakeClock(`${D}T04:00:00Z`);
    // The sweep alone: the delivery is queued, nothing is sent yet.
    await sweepOnce(site.org, clock);
    const [queued] = await deliveriesOf(site.org.orgId);
    expect(queued).toMatchObject({ status: "queued" });

    await optOut(resident.ctx);
    const { sent, services } = recorder();
    await runner(site, clock, services);
    const [after] = await deliveriesOf(site.org.orgId);
    expect(after).toMatchObject({ status: "skipped", error_code: "OPTED_OUT", attempts: 0 });
    expect(sent).toHaveLength(0);
    // The in-app reminder is still there.
    expect(await remindersOf(site.org.orgId)).toHaveLength(1);
  });

  // AC7
  it("refuses to turn the in-app reminder off and stores nothing", async () => {
    const { site, resident } = await owedSite("cons4");
    expect(
      await codeOf(
        setNotificationPreference(
          resident.ctx,
          { kind: "dues_reminder", channel: "in_app", enabled: false },
          commsDeps,
        ),
      ),
    ).toBe("CANNOT_DISABLE_ESSENTIAL");
    expect(await countRows(site.org.orgId, "notification_preferences")).toBe(0);
  });

  // AC7
  it("is per organisation: a choice in A leaves B's reminders alone", async () => {
    const a = await owedSite("cons5a");
    const b = await owedSite("cons5b");
    // The same account is a resident of both organisations.
    const userId = a.resident.userId;
    await withTenant(
      b.site.org,
      async (tx) => {
        await tx.execute(sql`
          insert into memberships (org_id, user_id, role, all_properties)
          values (${b.site.org.orgId}, ${userId}, 'resident', false)`);
        await tx.execute(
          sql`update residents set user_id = ${userId} where id = ${b.resident.residentId}::uuid`,
        );
      },
      database,
    );
    await optOut(a.resident.ctx);
    const { services } = recorder();
    await runner(a.site, fakeClock(`${D}T04:00:00Z`), services);
    await runner(b.site, fakeClock(`${D}T04:00:00Z`), services);
    expect((await deliveriesOf(a.site.org.orgId))[0]).toMatchObject({ status: "skipped" });
    expect((await deliveriesOf(b.site.org.orgId))[0]).toMatchObject({ status: "sent" });
  });

  // AC7
  it("still sends an urgent announcement to someone who turned announcement email off", async () => {
    const site = await newSite("cons6");
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    const warden = await newStaff(site.org, "warden", "all");
    await setNotificationPreference(
      warden.ctx,
      { kind: "announcement", channel: "email", enabled: false },
      commsDeps,
    );
    const { announcementId } = await publishAnnouncement(
      site.org.ownerCtx,
      {
        propertyIds: [site.p1],
        roles: ["warden"],
        title: "Gas leak",
        body: "Leave the building.",
        urgent: true,
        idempotencyKey: randomUUID(),
      },
      commsDeps,
    );
    const { sent, services } = recorder();
    await runner(site, fakeClock(`${D}T04:00:00Z`), services);
    expect(sent.map((m) => m.to)).toEqual([`${warden.userId}@inventory.example`]);
    expect((await deliveriesOf(site.org.orgId, announcementId))[0]).toMatchObject({
      kind: "announcement_urgent",
      status: "sent",
    });
  });
});
