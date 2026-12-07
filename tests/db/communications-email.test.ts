import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { publishAnnouncement } from "@/server/communications/announcements";
import {
  claimDeliveries,
  deliverySummary,
  listFailures,
  retryFailedEmails,
  sendAnnouncementEmails,
} from "@/server/communications/deliveries";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createMailDeliverer, type MailMessage, type MailResult } from "@/server/mail";
import { codeOf, database, newStaff, next, pool, run, setSubscription } from "../support/inventory";
import { commsDeps, countRows, key, label } from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * The email channel against the real database as app_rw (communications-02): AC6 (queued in the
 * publish transaction), AC7 (batches, leases, content, demo), AC8 (a failure is visible and
 * retryable).
 */
afterAll(() => pool.end());

/** A deliverer that records what it was asked to send and fails for chosen addresses. */
function recorder(failFor: Record<string, MailResult> = {}) {
  const sent: MailMessage[] = [];
  const deliver = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    const failure = failFor[message.to];
    if (failure) return failure;
    sent.push(message);
    return { ok: true, providerMessageId: "captured" };
  });
  return { sent, deliver };
}

/** `count` warden users on every property, in one statement each (bulk, not one by one). */
async function addWardens(site: Site, count: number) {
  const tag = `${run}-${next()}`;
  const users = Array.from({ length: count }, (_, i) => ({
    id: `mail-${tag}-${i}`,
    name: `Mail ${i}`,
    email: `mail-${tag}-${i}@mailtest.example`,
    emailVerified: true,
  }));
  await database.insert(schema.user).values(users);
  await withTenant(
    { orgId: site.org.orgId },
    (tx) =>
      tx.insert(schema.memberships).values(
        users.map((u) => ({
          orgId: site.org.orgId,
          userId: u.id,
          role: "warden" as const,
          allProperties: true,
        })),
      ),
    database,
  );
  return users;
}

async function publish(site: Site, extra: Record<string, unknown> = {}) {
  return publishAnnouncement(
    site.org.ownerCtx,
    {
      propertyIds: [site.p1],
      roles: ["warden"],
      title: label("Water off"),
      body: "Water is off from 10 to 2.",
      urgent: false,
      idempotencyKey: key(),
      ...extra,
    } as Parameters<typeof publishAnnouncement>[1],
    commsDeps,
  );
}

async function deliveries(orgId: string, announcementId: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{
        id: string;
        user_id: string;
        to_masked: string;
        status: string;
        kind: string;
        attempts: number;
        provider_message_id: string | null;
        error_code: string | null;
        dedup_key: string;
      }>(
        sql`select id, user_id, to_masked, status, kind, attempts, provider_message_id, error_code,
                   dedup_key
              from email_deliveries
             where org_id = ${orgId} and source_id = ${announcementId}::uuid order by id`,
      ),
    database,
  );
  return rows;
}

describe("queued in the publish transaction (AC6)", () => {
  let site: Site;
  let users: Awaited<ReturnType<typeof addWardens>>;

  beforeAll(async () => {
    site = await newSite("mailq");
    users = await addWardens(site, 5);
  });

  // AC6
  it("writes one queued delivery per recipient with a masked address and the dedup key", async () => {
    const result = await publish(site);
    const rows = await deliveries(site.org.orgId, result.announcementId);
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      const user = users.find((u) => u.id === row.user_id)!;
      expect(row).toMatchObject({
        status: "queued",
        kind: "announcement",
        attempts: 0,
        dedup_key: `announcement:${result.announcementId}:${row.user_id}:email`,
        to_masked: `m•••@mailtest.example`,
      });
      expect(row.to_masked).not.toContain(user.email);
      expect(row.to_masked).not.toContain(user.id);
    }
    const audit = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ after: { deliveriesQueued: number; deliveriesSkipped: number } }>(
          sql`select after from audit_log where action = 'announcement.published'
                and entity_id = ${result.announcementId}`,
        ),
      database,
    );
    expect(audit.rows[0]!.after).toMatchObject({ deliveriesQueued: 5, deliveriesSkipped: 0 });
  });

  // AC6
  it("leaves nothing behind when the publish fails after the inserts, and sends nothing", async () => {
    const before = [
      await countRows(site.org.orgId, "announcements"),
      await countRows(site.org.orgId, "notifications"),
      await countRows(site.org.orgId, "email_deliveries"),
      await countRows(site.org.orgId, "audit_log", sql`action = 'announcement.published'`),
    ];
    const { deliver } = recorder();
    await expect(
      publishAnnouncement(
        site.org.ownerCtx,
        {
          propertyIds: [site.p1],
          roles: ["warden"],
          title: "Doomed",
          body: "Never seen",
          urgent: false,
          idempotencyKey: key(),
        },
        {
          ...commsDeps,
          deliver,
          afterWrite: async () => {
            throw new Error("forced failure after the inserts");
          },
        },
      ),
    ).rejects.toThrow("forced failure");
    expect([
      await countRows(site.org.orgId, "announcements"),
      await countRows(site.org.orgId, "notifications"),
      await countRows(site.org.orgId, "email_deliveries"),
      await countRows(site.org.orgId, "audit_log", sql`action = 'announcement.published'`),
    ]).toEqual(before);
    expect(deliver).not.toHaveBeenCalled();
    // And nothing was captured for these recipients by the publish itself.
    const captured = await database.execute<{ n: number }>(
      sql`select count(*)::int as n from captured_mail where recipient like '%@mailtest.example'
            and subject like '%Doomed%'`,
    );
    expect(captured.rows[0]!.n).toBe(0);
  });
});

describe("sending in batches (AC7)", () => {
  let site: Site;
  let users: Awaited<ReturnType<typeof addWardens>>;
  const batch = { ...commsDeps.limits, ANNOUNCEMENT_EMAIL_BATCH: 30, MAIL_MAX_PER_SECOND: 1000 };

  beforeAll(async () => {
    site = await newSite("mailsend");
    users = await addWardens(site, 70);
  });

  const statuses = async (announcementId: string) =>
    (await deliveries(site.org.orgId, announcementId)).reduce<Record<string, number>>(
      (acc, row) => ({ ...acc, [row.status]: (acc[row.status] ?? 0) + 1 }),
      {},
    );

  // AC7
  it("sends 30, 30 and 10, then nothing, marking each row sent with a provider id", async () => {
    const { announcementId } = await publish(site);
    const { sent, deliver } = recorder();
    const deps = { ...commsDeps, limits: batch, deliver };
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps));
    }
    expect(results.map((r) => [r.sent, r.remaining])).toEqual([
      [30, 40],
      [30, 10],
      [10, 0],
      [0, 0],
    ]);
    expect(await statuses(announcementId)).toEqual({ sent: 70 });
    const rows = await deliveries(site.org.orgId, announcementId);
    expect(rows.every((r) => r.provider_message_id === "captured" && r.attempts === 1)).toBe(true);

    // Each mail goes to one recipient, with the subject, the body and an inbox link, and
    // names no other recipient.
    expect(sent).toHaveLength(70);
    expect(new Set(sent.map((m) => m.to)).size).toBe(70);
    const probe = sent[0]!;
    expect(probe.subject).toMatch(/^.+: Water off/);
    expect(probe.text).toContain("Water is off from 10 to 2.");
    expect(probe.text).toContain(`/o/${site.org.slug}/inbox`);
    for (const message of sent.slice(0, 5)) {
      for (const other of users) {
        if (other.email !== message.to) {
          expect(message.text).not.toContain(other.email);
          expect(message.html ?? "").not.toContain(other.email);
        }
      }
    }
  });

  // AC7
  it("sends each delivery exactly once when two requests run at the same time", async () => {
    const { announcementId } = await publish(site);
    const { sent, deliver } = recorder();
    const deps = { ...commsDeps, limits: batch, deliver };
    const both = await Promise.all([
      sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps),
      sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps),
    ]);
    expect(both.map((r) => r.sent).reduce((a, b) => a + b, 0)).toBe(60);
    await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    expect(sent).toHaveLength(70);
    expect(new Set(sent.map((m) => m.to)).size).toBe(70);
    expect(await statuses(announcementId)).toEqual({ sent: 70 });
  });

  // AC7
  it("takes a sending row again only after its lease expires", async () => {
    const { announcementId } = await publish(site);
    const clock = fakeClock("2026-12-07T10:00:00Z");
    const { sent, deliver } = recorder();
    const deps = { ...commsDeps, clock, limits: batch, deliver };
    // A request that crashed after claiming 30 rows: they stay `sending`.
    await withTenant(
      site.org,
      (tx) =>
        claimDeliveries(tx, {
          orgId: site.org.orgId,
          sourceType: "announcement",
          sourceId: announcementId,
          limit: 30,
          now: clock.now(),
        }),
      database,
    );
    // Inside the lease they are left alone: only the other 40 are available.
    const first = await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    const second = await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    expect([first.sent, second.sent, second.remaining]).toEqual([30, 10, 0]);
    expect(await statuses(announcementId)).toEqual({ sent: 40, sending: 30 });
    // The lease expires and the next send takes them.
    clock.advance(61_000);
    const third = await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    expect(third).toMatchObject({ sent: 30, remaining: 0 });
    expect(await statuses(announcementId)).toEqual({ sent: 70 });
    expect(sent).toHaveLength(70);
    const reclaimed = (await deliveries(site.org.orgId, announcementId)).filter(
      (r) => r.attempts === 2,
    );
    expect(reclaimed).toHaveLength(30);
  });

  // AC7
  it("captures a demo organisation's mail even when the backend is SES, never calling SES", async () => {
    const demo = await newSite("maildemo");
    await addWardens(demo, 3);
    await database.execute(
      sql`update organizations set is_demo = true where id = ${demo.org.orgId}`,
    );
    const { announcementId } = await publish(demo);
    const ses = { send: vi.fn(async () => "ses-message-id") };
    const capture = { send: vi.fn(async () => "captured") };
    const deliver = createMailDeliverer({ backend: ses, capture, log: () => ({}) as never });
    const result = await sendAnnouncementEmails(
      demo.org.ownerCtx,
      { announcementId },
      { ...commsDeps, limits: batch, deliver },
    );
    expect(result).toMatchObject({ sent: 3, remaining: 0 });
    expect(ses.send).not.toHaveBeenCalled();
    expect(capture.send).toHaveBeenCalledTimes(3);
    const rows = await deliveries(demo.org.orgId, announcementId);
    expect(rows.every((r) => r.provider_message_id === "captured")).toBe(true);
  });

  // AC7
  it("skips a recipient whose membership was revoked after the publish (REVOKED)", async () => {
    const other = await newSite("mailrevoked");
    const staff = await newStaff(other.org, "warden", "all");
    const { announcementId } = await publish(other);
    await withTenant(
      other.org,
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(sql`${schema.memberships.id} = ${staff.membershipId}`),
      database,
    );
    const { sent, deliver } = recorder();
    const result = await sendAnnouncementEmails(
      other.org.ownerCtx,
      { announcementId },
      { ...commsDeps, limits: batch, deliver },
    );
    expect(result).toMatchObject({ sent: 0, skipped: 1, remaining: 0 });
    expect(sent).toHaveLength(0);
    const rows = await deliveries(other.org.orgId, announcementId);
    expect(rows[0]).toMatchObject({ status: "skipped", error_code: "REVOKED" });
  });
});

describe("a failure is visible and retryable (AC8)", () => {
  let site: Site;
  let users: Awaited<ReturnType<typeof addWardens>>;
  const limits = {
    ...commsDeps.limits,
    ANNOUNCEMENT_EMAIL_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 2,
  };

  beforeAll(async () => {
    site = await newSite("mailfail");
    users = await addWardens(site, 4);
  });

  // AC8
  it("marks one failed delivery, shows it in the log, and a retry sends it", async () => {
    const { announcementId } = await publish(site);
    const bad = users[2]!;
    const { sent, deliver } = recorder({ [bad.email]: { ok: false, errorCode: "MAIL_REJECTED" } });
    const deps = { ...commsDeps, limits, deliver };
    const result = await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    expect(result).toMatchObject({ sent: 3, failed: 1, remaining: 0 });
    expect(sent).toHaveLength(3);

    const failed = (await deliveries(site.org.orgId, announcementId)).filter(
      (r) => r.status === "failed",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ error_code: "MAIL_REJECTED", attempts: 1, user_id: bad.id });

    const summary = await deliverySummary(site.org.ownerCtx, { announcementId }, deps);
    expect(summary).toMatchObject({ sent: 3, failed: 1, queued: 0, retryable: 1 });
    const log = await listFailures(site.org.ownerCtx, { announcementId }, deps);
    expect(log.total).toBe(1);
    expect(log.failures[0]).toMatchObject({
      toMasked: "m•••@mailtest.example",
      errorCode: "MAIL_REJECTED",
      attempts: 1,
      gaveUp: false,
    });
    expect(log.failures[0]!.lastAttemptAt).toBeInstanceOf(Date);
    expect(JSON.stringify(log)).not.toContain(bad.email);

    // Retry: re-queued, one audit row with the count and no address, and the next send works.
    expect(await retryFailedEmails(site.org.ownerCtx, { announcementId }, deps)).toEqual({
      requeued: 1,
    });
    const audit = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ after: unknown }>(
          sql`select after from audit_log where action = 'announcement.emails_retried'
                and entity_id = ${announcementId}`,
        ),
      database,
    );
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows[0]!.after)).toBe(JSON.stringify({ requeued: 1 }));
    const ok = recorder();
    const again = await sendAnnouncementEmails(
      site.org.ownerCtx,
      { announcementId },
      { ...deps, deliver: ok.deliver },
    );
    expect(again).toMatchObject({ sent: 1, failed: 0, remaining: 0 });
    expect(ok.sent.map((m) => m.to)).toEqual([bad.email]);
    expect((await deliverySummary(site.org.ownerCtx, { announcementId }, deps)).failed).toBe(0);
  });

  // AC8
  it("does not re-queue a delivery that reached MAIL_MAX_ATTEMPTS, and labels it as given up", async () => {
    const { announcementId } = await publish(site);
    const bad = users[0]!;
    const { deliver } = recorder({ [bad.email]: { ok: false, errorCode: "MAIL_UNAVAILABLE" } });
    const deps = { ...commsDeps, limits, deliver };
    await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    expect(await retryFailedEmails(site.org.ownerCtx, { announcementId }, deps)).toEqual({
      requeued: 1,
    });
    await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    // Two failed attempts: at the limit.
    expect(await retryFailedEmails(site.org.ownerCtx, { announcementId }, deps)).toEqual({
      requeued: 0,
    });
    const log = await listFailures(site.org.ownerCtx, { announcementId }, deps);
    expect(log.failures[0]).toMatchObject({
      attempts: 2,
      gaveUp: true,
      errorCode: "MAIL_UNAVAILABLE",
    });
    expect((await deliverySummary(site.org.ownerCtx, { announcementId }, deps)).retryable).toBe(0);
  });
});

describe("who may send and retry (AC3, AC11)", () => {
  // AC3
  it("treats an announcement outside a scoped warden's properties as not found", async () => {
    const site = await newSite("mailscope");
    const warden = await newStaff(site.org, "warden", [site.p1]);
    await newStaff(site.org, "warden", "all");
    const both = await publishAnnouncement(
      site.org.ownerCtx,
      {
        propertyIds: [site.p1, site.p2],
        roles: ["warden"],
        title: "Both",
        body: "Both properties",
        urgent: false,
        idempotencyKey: key(),
      },
      commsDeps,
    );
    const { deliver } = recorder();
    const deps = { ...commsDeps, deliver };
    const input = { announcementId: both.announcementId };
    expect(await codeOf(sendAnnouncementEmails(warden.ctx, input, deps))).toBe("NOT_FOUND");
    expect(await codeOf(retryFailedEmails(warden.ctx, input, deps))).toBe("NOT_FOUND");
    expect(await codeOf(deliverySummary(warden.ctx, input, deps))).toBe("NOT_FOUND");
    expect(await codeOf(listFailures(warden.ctx, input, deps))).toBe("NOT_FOUND");
    expect(deliver).not.toHaveBeenCalled();
  });

  // AC11
  it("refuses an accountant (FORBIDDEN) and a read-only organisation (ORG_READ_ONLY), leaving mail queued", async () => {
    const site = await newSite("mailroles");
    await newStaff(site.org, "warden", "all");
    const accountant = await newStaff(site.org, "accountant", "all");
    const { announcementId } = await publish(site);
    const { deliver } = recorder();
    const deps = { ...commsDeps, deliver };
    for (const action of [sendAnnouncementEmails, retryFailedEmails] as const) {
      expect(await codeOf(action(accountant.ctx, { announcementId }, deps))).toBe("FORBIDDEN");
    }
    expect(await codeOf(deliverySummary(accountant.ctx, { announcementId }, deps))).toBe(
      "FORBIDDEN",
    );
    await setSubscription(site.org, { status: "read_only" });
    const owner = await newStaff(site.org, "owner", "all");
    expect(await codeOf(sendAnnouncementEmails(owner.ctx, { announcementId }, deps))).toBe(
      "ORG_READ_ONLY",
    );
    expect(await codeOf(retryFailedEmails(owner.ctx, { announcementId }, deps))).toBe(
      "ORG_READ_ONLY",
    );
    // Reading still works, and the mail is still queued.
    const summary = await deliverySummary(owner.ctx, { announcementId }, deps);
    expect(summary.queued).toBe(1);
    expect(deliver).not.toHaveBeenCalled();
  });
});
