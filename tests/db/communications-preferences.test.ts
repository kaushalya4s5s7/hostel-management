import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { previewAudience } from "@/server/communications/audience";
import { publishAnnouncement } from "@/server/communications/announcements";
import { sendAnnouncementEmails } from "@/server/communications/deliveries";
import { listPreferences, setNotificationPreference } from "@/server/communications/preferences";
import { withTenant } from "@/server/db/tenant";
import type { MailMessage, MailResult } from "@/server/mail";
import {
  codeOf,
  database,
  fieldErrorsOf,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import { commsDeps, countRows, key, label, notificationsOf } from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * Consent and preferences against the real database as app_rw (communications-03, AC9): the
 * default is on, an opt-out is audited and respected at publish and at send time, essential
 * pairs can't be turned off, urgent email overrides the choice, and preferences are per
 * organisation and work in a read-only one.
 */
afterAll(() => pool.end());

type Staff = Awaited<ReturnType<typeof newStaff>>;

function recorder() {
  const sent: MailMessage[] = [];
  const deliver = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    sent.push(message);
    return { ok: true, providerMessageId: "captured" };
  });
  return { sent, deliver };
}

async function deliveriesOf(orgId: string, announcementId: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ user_id: string; status: string; kind: string; error_code: string | null }>(
        sql`select user_id, status, kind, error_code from email_deliveries
             where org_id = ${orgId} and source_id = ${announcementId}::uuid`,
      ),
    database,
  );
  return rows;
}

async function preferenceAudit(orgId: string, userId: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
        sql`select before, after from audit_log
             where org_id = ${orgId} and action = 'notification.preference_changed'
               and actor_user_id = ${userId} order by id`,
      ),
    database,
  );
  return rows;
}

const publish = (site: Site, extra: Record<string, unknown> = {}) =>
  publishAnnouncement(
    site.org.ownerCtx,
    {
      propertyIds: [site.p1],
      roles: ["warden"],
      title: label("Notice"),
      body: "Something to know.",
      urgent: false,
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof publishAnnouncement>[1],
    commsDeps,
  );

describe("announcement email preferences (AC9)", () => {
  let site: Site;
  let on: Staff;
  let off: Staff;

  beforeAll(async () => {
    site = await newSite("pref");
    on = await newStaff(site.org, "warden", "all");
    off = await newStaff(site.org, "warden", "all");
  });

  const turnOff = (who: Staff, ctx = who.ctx) =>
    setNotificationPreference(
      ctx,
      { kind: "announcement", channel: "email", enabled: false },
      commsDeps,
    );

  // AC9
  it("is on by default, and turning it off stores it and writes one audit row (before on, after off)", async () => {
    const rows = await listPreferences(off.ctx, commsDeps);
    const announcement = rows.find((r) => r.kind === "announcement")!;
    expect(announcement.channels).toEqual([
      { channel: "in_app", rule: "essential", enabled: true },
      { channel: "email", rule: "optional", enabled: true },
    ]);
    expect(await turnOff(off)).toMatchObject({ changed: true, enabled: false });
    const after = await listPreferences(off.ctx, commsDeps);
    expect(after.find((r) => r.kind === "announcement")!.channels[1]).toMatchObject({
      enabled: false,
    });
    const audit = await preferenceAudit(site.org.orgId, off.userId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      before: { kind: "announcement", channel: "email", enabled: true },
      after: { kind: "announcement", channel: "email", enabled: false },
    });
  });

  // AC9
  it("writes one audit row when the same value is set twice", async () => {
    const before = (await preferenceAudit(site.org.orgId, off.userId)).length;
    expect(await turnOff(off)).toMatchObject({ changed: false });
    expect((await preferenceAudit(site.org.orgId, off.userId)).length).toBe(before);
  });

  // AC9
  it("skips the next announcement's email for them but still writes their in-app notification", async () => {
    const { announcementId } = await publish(site);
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    expect(rows.find((r) => r.user_id === off.userId)).toMatchObject({
      status: "skipped",
      error_code: "OPTED_OUT",
    });
    expect(rows.find((r) => r.user_id === on.userId)).toMatchObject({ status: "queued" });
    const notes = await notificationsOf(site.org.orgId, { announcementId, userId: off.userId });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: "announcement", read_at: null });
    // The preview says how many will also get an email.
    const preview = await previewAudience(
      site.org.ownerCtx,
      { propertyIds: [site.p1], roles: ["warden"] },
      commsDeps,
    );
    expect(preview).toMatchObject({ total: 2, emails: 1 });
    expect(
      (
        await previewAudience(
          site.org.ownerCtx,
          { propertyIds: [site.p1], roles: ["warden"], urgent: true },
          commsDeps,
        )
      ).emails,
    ).toBe(2);
  });

  // AC9
  it("skips a delivery queued before the change when it is sent", async () => {
    const late = await newStaff(site.org, "warden", "all");
    const { announcementId } = await publish(site);
    expect(
      (await deliveriesOf(site.org.orgId, announcementId)).find((r) => r.user_id === late.userId)!
        .status,
    ).toBe("queued");
    await turnOff(late);
    const { sent, deliver } = recorder();
    const result = await sendAnnouncementEmails(
      site.org.ownerCtx,
      { announcementId },
      { ...commsDeps, deliver },
    );
    expect(result).toMatchObject({ skipped: 1, remaining: 0 });
    expect(sent.map((m) => m.to)).not.toContain(`${late.userId}@inventory.example`);
    expect(
      (await deliveriesOf(site.org.orgId, announcementId)).find((r) => r.user_id === late.userId),
    ).toMatchObject({ status: "skipped", error_code: "OPTED_OUT" });
  });

  // AC9
  it("queues an urgent announcement's email for the opted-out user too", async () => {
    const { announcementId } = await publish(site, { urgent: true });
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    expect(rows.find((r) => r.user_id === off.userId)).toMatchObject({
      status: "queued",
      kind: "announcement_urgent",
    });
    const notes = await notificationsOf(site.org.orgId, { announcementId, userId: off.userId });
    expect(notes[0]).toMatchObject({ kind: "announcement_urgent" });
    const { sent, deliver } = recorder();
    await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, { ...commsDeps, deliver });
    expect(sent.map((m) => m.to)).toContain(`${off.userId}@inventory.example`);
    expect(sent[0]!.subject).toMatch(/^Urgent: /);
  });
});

describe("essential pairs and bad input (AC9)", () => {
  let site: Site;
  let member: Staff;

  beforeAll(async () => {
    site = await newSite("prefess");
    member = await newStaff(site.org, "warden", "all");
  });

  const set = (input: Record<string, unknown>) =>
    setNotificationPreference(member.ctx, input as never, commsDeps);

  // AC9
  it("refuses turning off in-app for any kind, and urgent email, storing and auditing nothing", async () => {
    const before = [
      await countRows(site.org.orgId, "notification_preferences"),
      await countRows(site.org.orgId, "audit_log", sql`action = 'notification.preference_changed'`),
    ];
    for (const kind of ["announcement", "announcement_urgent", "ticket_update"]) {
      expect(await codeOf(set({ kind, channel: "in_app", enabled: false }))).toBe(
        "CANNOT_DISABLE_ESSENTIAL",
      );
    }
    expect(
      await codeOf(set({ kind: "announcement_urgent", channel: "email", enabled: false })),
    ).toBe("CANNOT_DISABLE_ESSENTIAL");
    expect([
      await countRows(site.org.orgId, "notification_preferences"),
      await countRows(site.org.orgId, "audit_log", sql`action = 'notification.preference_changed'`),
    ]).toEqual(before);
    // Turning an essential one "on" changes nothing and is no error.
    expect(
      await set({ kind: "announcement_urgent", channel: "email", enabled: true }),
    ).toMatchObject({
      changed: false,
    });
  });

  // AC9
  it("refuses an unknown kind or channel, and a channel that isn't offered, as a validation error", async () => {
    expect(
      await fieldErrorsOf(set({ kind: "newsletter", channel: "email", enabled: false })),
    ).toContain("kind");
    expect(
      await fieldErrorsOf(set({ kind: "announcement", channel: "sms", enabled: false })),
    ).toContain("channel");
    expect(
      await fieldErrorsOf(set({ kind: "ticket_update", channel: "email", enabled: false })),
    ).toContain("channel");
  });

  // AC9
  it("lists the kinds on the pages including dues reminders, and no not-offered channel", async () => {
    const rows = await listPreferences(member.ctx, commsDeps);
    expect(rows.map((r) => r.kind)).toEqual([
      "announcement",
      "announcement_urgent",
      "ticket_update",
      "dues_reminder",
    ]);
    // AC7: reminder email is optional and on by default; the in-app one is essential.
    expect(rows.find((r) => r.kind === "dues_reminder")!.channels).toEqual([
      { channel: "in_app", rule: "essential", enabled: true },
      { channel: "email", rule: "optional", enabled: true },
    ]);
    expect(rows.find((r) => r.kind === "ticket_update")!.channels.map((c) => c.channel)).toEqual([
      "in_app",
    ]);
    expect(rows.find((r) => r.kind === "announcement_urgent")!.channels).toEqual([
      { channel: "in_app", rule: "essential", enabled: true },
      { channel: "email", rule: "essential", enabled: true },
    ]);
  });
});

describe("per organisation, and in a read-only organisation (AC9)", () => {
  // AC9
  it("does not change deliveries in another organisation", async () => {
    const a = await newSite("prefa");
    const b = await newSite("prefb");
    const inA = await newStaff(a.org, "warden", "all");
    // The same account is a warden of organisation B too.
    await withTenant(
      b.org,
      (tx) =>
        tx.execute(sql`insert into memberships (org_id, user_id, role, all_properties)
                       values (${b.org.orgId}, ${inA.userId}, 'warden', true)`),
      database,
    );
    await setNotificationPreference(
      inA.ctx,
      { kind: "announcement", channel: "email", enabled: false },
      commsDeps,
    );
    const inB = (await publish(b)).announcementId;
    expect(
      (await deliveriesOf(b.org.orgId, inB)).find((r) => r.user_id === inA.userId)!.status,
    ).toBe("queued");
    const inAnnouncement = (await publish(a)).announcementId;
    expect(
      (await deliveriesOf(a.org.orgId, inAnnouncement)).find((r) => r.user_id === inA.userId)!
        .status,
    ).toBe("skipped");
  });

  // AC9
  it("can still be changed while the organisation is read-only", async () => {
    const site = await newSite("prefro");
    await setSubscription(site.org, { status: "read_only" });
    const member = await newStaff(site.org, "warden", "all");
    expect(
      await setNotificationPreference(
        member.ctx,
        { kind: "announcement", channel: "email", enabled: false },
        commsDeps,
      ),
    ).toMatchObject({ changed: true });
    expect((await listPreferences(member.ctx, commsDeps))[0]!.channels[1]).toMatchObject({
      enabled: false,
    });
  });
});
