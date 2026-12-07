import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { publishAnnouncement, type PublishHooks } from "@/server/communications/announcements";
import type { CommunicationsDeps } from "@/server/communications/common";
import { retryFailedEmails, sendAnnouncementEmails } from "@/server/communications/deliveries";
import { EMAIL_DISPATCH_JOB, handleEmailDispatch } from "@/server/communications/dispatch";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { registerJob, type JobServices } from "@/server/jobs/registry";
import { createMailDeliverer, type MailMessage, type MailResult } from "@/server/mail";
import { database, newStaff, pool, setSubscription } from "../support/inventory";
import { addWardens, commsDeps, deliveriesOf, jobsOf, key, label } from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * The outbox dispatch of email deliveries against the real database (communications-part-2-01):
 * AC1 (sent by a job without a page), AC2 (automatic retry with backoff), AC3 (read-only, closed,
 * grace and the send-time skips).
 */
afterAll(() => pool.end());

const LIMITS = {
  MAIL_DISPATCH_BATCH: 30,
  MAIL_MAX_PER_SECOND: 1000,
  MAIL_MAX_ATTEMPTS: 5,
  JOB_MAX_ATTEMPTS: 5,
  GRACE_DAYS: 7,
};

/** A capture mailer: records every message and fails chosen recipients. */
function recorder(failFor: Record<string, MailResult> = {}) {
  const sent: MailMessage[] = [];
  const deliverMail = vi.fn(async (message: MailMessage): Promise<MailResult> => {
    const failure = failFor[message.to];
    if (failure) return failure;
    sent.push(message);
    return { ok: true, providerMessageId: `msg-${sent.length}` };
  });
  return { sent, deliverMail };
}

const services = (deliverMail: JobServices["deliverMail"]): JobServices => ({
  limits: LIMITS,
  deliverMail,
  baseUrl: "http://127.0.0.1:3000",
});

/** An organisation that never lapses (the fake clock runs weeks ahead of the trial). */
async function activeSite(name: string, wardens = 0) {
  const site = await newSite(name);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  const users = wardens > 0 ? await addWardens(site.org, wardens) : [];
  return { site, users };
}

function publish(
  site: Site,
  extra: Record<string, unknown> = {},
  deps: CommunicationsDeps & PublishHooks = commsDeps,
) {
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
    deps,
  );
}

const T0 = "2027-01-10T04:00:00Z";
const work = (site: Site, clock: FakeClock, svc: JobServices, jobIds?: string[]) =>
  runJobs({
    budgetMs: 60_000,
    orgId: site.org.orgId,
    clock,
    database,
    limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
    services: svc,
    ...(jobIds ? { only: jobIds } : {}),
  });

const countBy = (rows: { status: string }[]) =>
  rows.reduce<Record<string, number>>(
    (acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }),
    {},
  );

describe("email goes out through a job (AC1)", () => {
  let site: Site;
  let users: Awaited<ReturnType<typeof addWardens>>;

  beforeAll(async () => {
    ({ site, users } = await activeSite("dispatch1", 70));
  });

  // AC1
  it("enqueues one dispatch job in the publish transaction, and none on a forced rollback", async () => {
    const before = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    await expect(
      publish(
        site,
        {},
        {
          ...commsDeps,
          afterWrite: async () => {
            throw new Error("forced failure after the inserts");
          },
        },
      ),
    ).rejects.toThrow("forced failure");
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(before);

    const { deliverMail } = recorder();
    const deliver = vi.fn();
    const { announcementId } = await publish(site, {}, { ...commsDeps, deliver });
    const jobs = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).filter(
      (j) => j.dedup_key === `email_dispatch:announcement:${announcementId}`,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "queued", payload: {} });
    // The publish itself sends nothing and runs nothing: the job waits for the runner.
    expect(deliver).not.toHaveBeenCalled();
    expect(deliverMail).not.toHaveBeenCalled();
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ queued: 70 });
  });

  // AC1
  it("sends 70 deliveries in batches of 30 with no page call", async () => {
    const { announcementId } = await publish(site);
    const { sent, deliverMail } = recorder();
    const clock = fakeClock(T0);
    // One handler call is one batch.
    const first = await withTenant(
      site.org,
      (tx) =>
        handleEmailDispatch(
          tx,
          {
            id: randomUUID(),
            orgId: site.org.orgId,
            type: EMAIL_DISPATCH_JOB,
            payload: {},
            attempts: 0,
          },
          { clock, deadline: Date.now() + 60_000, services: services(deliverMail) },
        ),
      database,
    );
    expect(first).toEqual({ done: false });
    expect(sent.length).toBe(30);

    // The runner sends the rest (and whatever earlier tests left queued) without any page call.
    await work(site, clock, services(deliverMail));
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    expect(countBy(rows)).toEqual({ sent: 70 });
    expect(rows.every((r) => r.provider_message_id?.startsWith("msg-"))).toBe(true);
    // Each captured email goes to one recipient, once per announcement.
    expect(new Set(sent.map((m) => `${m.to}|${m.subject}`)).size).toBe(sent.length);
    for (const message of sent.slice(0, 5)) {
      for (const other of users) {
        if (other.email !== message.to) expect(message.text).not.toContain(other.email);
      }
    }
    const [job] = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).filter(
      (j) => j.dedup_key === `email_dispatch:announcement:${announcementId}`,
    );
    expect(job!.status).toBe("succeeded");
  });

  // AC1
  it("sends each delivery once when sendAnnouncementEmails and the runner run together", async () => {
    const { announcementId } = await publish(site);
    const { sent, deliverMail } = recorder();
    const clock = fakeClock(T0);
    // One clock for both, so a lease taken by one is not "expired" for the other.
    const deps = { ...commsDeps, clock, deliver: deliverMail };
    await Promise.all([
      sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps),
      work(site, clock, services(deliverMail)),
    ]);
    await sendAnnouncementEmails(site.org.ownerCtx, { announcementId }, deps);
    await work(site, clock, services(deliverMail));
    const mine = (await deliveriesOf(site.org.orgId, announcementId)).map((r) => r.user_id);
    expect(mine).toHaveLength(70);
    const to = sent.map((m) => m.to);
    expect(new Set(to).size).toBe(to.length);
    expect(to.filter((address) => users.some((u) => u.email === address))).toHaveLength(70);
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ sent: 70 });
  });

  // AC1
  it("sends an invoice-source delivery in the same run and leaves another organisation alone", async () => {
    const { site: mine, users: wardens } = await activeSite("dispatch1b", 2);
    const { site: other, users: others } = await activeSite("dispatch1c", 1);
    const { announcementId } = await publish(mine);
    const otherPublished = await publish(other);
    // A delivery of another source, as the reminder sweep will write it.
    const extra = wardens[0]!;
    await withTenant(
      mine.org,
      (tx) =>
        tx.execute(sql`
          insert into email_deliveries (org_id, source_type, source_id, user_id, to_masked, kind,
                                        status, dedup_key)
          values (${mine.org.orgId}, 'invoice', ${announcementId}::uuid, ${extra.id}, 'm•••@x', 'announcement',
                  'queued', ${`test-invoice:${randomUUID()}`})`),
      database,
    );
    const { sent, deliverMail } = recorder();
    await work(mine, fakeClock(T0), services(deliverMail));
    const rows = await deliveriesOf(mine.org.orgId);
    expect(countBy(rows)).toEqual({ sent: 3 });
    expect(rows.some((r) => r.source_type === "invoice" && r.status === "sent")).toBe(true);
    expect(sent.map((m) => m.to).sort()).toEqual(
      [...wardens.map((u) => u.email), extra.email].sort(),
    );
    const untouched = await deliveriesOf(other.org.orgId, otherPublished.announcementId);
    expect(countBy(untouched)).toEqual({ queued: 1 });
    expect(others).toHaveLength(1);
  });

  // AC1
  it("captures a demo organisation's mail even with the SES backend, never calling SES", async () => {
    const { site: demo } = await activeSite("dispatchdemo", 3);
    await database.execute(
      sql`update organizations set is_demo = true where id = ${demo.org.orgId}`,
    );
    await publish(demo);
    const ses = { send: vi.fn(async () => "ses-message-id") };
    const capture = { send: vi.fn(async () => "captured") };
    const deliverMail = createMailDeliverer({ backend: ses, capture, log: () => ({}) as never });
    await work(demo, fakeClock(T0), services(deliverMail));
    expect(ses.send).not.toHaveBeenCalled();
    expect(capture.send).toHaveBeenCalledTimes(3);
    const rows = await deliveriesOf(demo.org.orgId);
    expect(rows.every((r) => r.status === "sent" && r.provider_message_id === "captured")).toBe(
      true,
    );
  });
});

describe("temporary failures are retried on their own (AC2)", () => {
  // AC2
  it("retries MAIL_UNAVAILABLE after 2 minutes, not 1, and records the job as not failed", async () => {
    const { site, users } = await activeSite("dispatch2a", 3);
    const bad = users[1]!;
    const { announcementId } = await publish(site);
    const clock = fakeClock(T0);
    const flaky = recorder({ [bad.email]: { ok: false, errorCode: "MAIL_UNAVAILABLE" } });
    await work(site, clock, services(flaky.deliverMail));

    const failed = (await deliveriesOf(site.org.orgId, announcementId)).find(
      (r) => r.user_id === bad.id,
    )!;
    expect(failed).toMatchObject({ status: "failed", attempts: 1, error_code: "MAIL_UNAVAILABLE" });
    const [job] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(job).toMatchObject({ status: "queued", attempts: 0, last_error: null });
    expect(new Date(job!.run_after).toISOString()).toBe("2027-01-10T04:02:00.000Z");

    // At +1 minute a fresh dispatch job claims nothing.
    clock.set("2027-01-10T04:01:00Z");
    const healthy = recorder();
    const probe = async () =>
      withTenant(
        site.org,
        (tx) =>
          handleEmailDispatch(
            tx,
            {
              id: randomUUID(),
              orgId: site.org.orgId,
              type: EMAIL_DISPATCH_JOB,
              payload: {},
              attempts: 0,
            },
            { clock, deadline: Date.now() + 60_000, services: services(healthy.deliverMail) },
          ),
        database,
      );
    const early = await probe();
    expect(healthy.deliverMail).not.toHaveBeenCalled();
    expect(early.done).toBe(false);
    expect(early.runAfter?.toISOString()).toBe("2027-01-10T04:02:00.000Z");

    // At +2 minutes it is claimed and sent.
    clock.set("2027-01-10T04:02:00Z");
    expect(await probe()).toEqual({ done: true });
    expect(healthy.sent.map((m) => m.to)).toEqual([bad.email]);
    const after = (await deliveriesOf(site.org.orgId, announcementId)).find(
      (r) => r.user_id === bad.id,
    )!;
    expect(after).toMatchObject({ status: "sent", attempts: 2, error_code: null });
  });

  // AC2
  it("gives up after MAIL_MAX_ATTEMPTS, after waits of 2, 4, 8 and 16 minutes between attempts", async () => {
    const { site, users } = await activeSite("dispatch2b", 1);
    const bad = users[0]!;
    const { announcementId } = await publish(site);
    const clock = fakeClock(T0);
    const down = recorder({ [bad.email]: { ok: false, errorCode: "MAIL_UNAVAILABLE" } });
    const svc = services(down.deliverMail);
    const attemptTimes: string[] = [];
    // Attempt n waits min(2^n, 60) minutes after attempt n-1: attempts at 0, 2, 6, 14 and 30.
    for (const minutes of [0, 2, 6, 14, 30]) {
      clock.set(new Date(Date.parse(T0) + minutes * 60_000));
      await work(site, clock, svc);
      const row = (await deliveriesOf(site.org.orgId, announcementId))[0]!;
      attemptTimes.push(`${minutes}:${row.attempts}`);
    }
    expect(attemptTimes).toEqual(["0:1", "2:2", "6:3", "14:4", "30:5"]);
    const row = (await deliveriesOf(site.org.orgId, announcementId))[0]!;
    expect(row).toMatchObject({ status: "failed", attempts: 5, error_code: "MAIL_UNAVAILABLE" });
    const [job] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(job!.status).toBe("succeeded");

    // Never claimed again, however much later.
    clock.set("2027-02-10T04:00:00Z");
    const probe = await withTenant(
      site.org,
      (tx) =>
        handleEmailDispatch(
          tx,
          {
            id: randomUUID(),
            orgId: site.org.orgId,
            type: EMAIL_DISPATCH_JOB,
            payload: {},
            attempts: 0,
          },
          { clock, deadline: Date.now() + 60_000, services: svc },
        ),
      database,
    );
    expect(probe).toEqual({ done: true });
    expect(down.deliverMail).toHaveBeenCalledTimes(5);
  });

  // AC2
  it("does not retry MAIL_REJECTED by itself, but retryFailedEmails re-queues it with a job", async () => {
    const { site, users } = await activeSite("dispatch2c", 2);
    const bad = users[0]!;
    const { announcementId } = await publish(site);
    const clock = fakeClock(T0);
    const rejecting = recorder({ [bad.email]: { ok: false, errorCode: "MAIL_REJECTED" } });
    await work(site, clock, services(rejecting.deliverMail));
    clock.set("2027-01-12T04:00:00Z");
    await work(site, clock, services(rejecting.deliverMail));
    expect(rejecting.deliverMail.mock.calls.filter(([m]) => m.to === bad.email)).toHaveLength(1);
    const failed = (await deliveriesOf(site.org.orgId, announcementId)).find(
      (r) => r.user_id === bad.id,
    )!;
    expect(failed).toMatchObject({ status: "failed", error_code: "MAIL_REJECTED", attempts: 1 });

    const jobsBefore = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    expect(await retryFailedEmails(site.org.ownerCtx, { announcementId }, commsDeps)).toEqual({
      requeued: 1,
    });
    const jobsAfter = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(jobsAfter).toHaveLength(jobsBefore + 1);
    expect(jobsAfter.at(-1)).toMatchObject({ status: "queued", dedup_key: null });

    const healthy = recorder();
    await work(site, clock, services(healthy.deliverMail));
    expect(healthy.sent.map((m) => m.to)).toEqual([bad.email]);

    // A retry that moved nothing enqueues nothing.
    const count = (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).length;
    expect(await retryFailedEmails(site.org.ownerCtx, { announcementId }, commsDeps)).toEqual({
      requeued: 0,
    });
    expect(await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB)).toHaveLength(count);
  });

  // AC2
  it("rolls the whole batch back on a database error and lets the runner retry the job", async () => {
    const { site } = await activeSite("dispatch2d", 4);
    const { announcementId } = await publish(site);
    const clock = fakeClock(T0);
    const { deliverMail } = recorder();
    registerJob(EMAIL_DISPATCH_JOB, async (tx, job, context) => {
      await handleEmailDispatch(tx, job, context);
      throw new Error("forced database error after the batch");
    });
    try {
      await work(site, clock, services(deliverMail), [
        (await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB))[0]!.id,
      ]);
    } finally {
      registerJob(EMAIL_DISPATCH_JOB, handleEmailDispatch);
    }
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    expect(countBy(rows)).toEqual({ queued: 4 });
    expect(rows.every((r) => r.attempts === 0 && r.provider_message_id === null)).toBe(true);
    const [job] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(job).toMatchObject({ status: "queued", attempts: 1 });
    // The runner's backoff (2 minutes) then the real handler sends the batch.
    clock.set("2027-01-10T04:03:00Z");
    await work(site, clock, services(deliverMail));
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ sent: 4 });
  });
});

describe("read-only, closed and grace organisations; skips at send time (AC3)", () => {
  // AC3
  it("defers a read-only organisation by 24 hours, then sends after renewal", async () => {
    const { site } = await activeSite("dispatch3a", 3);
    const { announcementId } = await publish(site);
    await setSubscription(site.org, { status: "read_only" });
    const clock = fakeClock(T0);
    const { sent, deliverMail } = recorder();
    await work(site, clock, services(deliverMail));
    expect(sent).toHaveLength(0);
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ queued: 3 });
    const [job] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(job!.status).toBe("queued");
    expect(new Date(job!.run_after).toISOString()).toBe("2027-01-11T04:00:00.000Z");

    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    clock.set("2027-01-11T04:00:00Z");
    await work(site, clock, services(deliverMail));
    expect(sent).toHaveLength(3);
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ sent: 3 });
  });

  // AC3
  it("skips queued and retryable failed rows of a closed organisation as ORG_CLOSED", async () => {
    const { site } = await activeSite("dispatch3b", 3);
    const { announcementId } = await publish(site);
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`
          update email_deliveries set status = 'failed', error_code = 'MAIL_UNAVAILABLE', attempts = 1,
                                      last_attempt_at = ${T0}::timestamptz
           where id = ${rows[0]!.id}::uuid`),
      database,
    );
    await setSubscription(site.org, { status: "closed" });
    const { sent, deliverMail } = recorder();
    await work(site, fakeClock(T0), services(deliverMail));
    expect(sent).toHaveLength(0);
    const after = await deliveriesOf(site.org.orgId, announcementId);
    expect(after.every((r) => r.status === "skipped" && r.error_code === "ORG_CLOSED")).toBe(true);
    const [job] = await jobsOf(site.org.orgId, EMAIL_DISPATCH_JOB);
    expect(job!.status).toBe("succeeded");
  });

  // AC3
  it("sends normally in the grace period", async () => {
    const { site } = await activeSite("dispatch3c", 2);
    const { announcementId } = await publish(site);
    const clock = fakeClock(T0);
    await setSubscription(site.org, {
      status: "active",
      currentPeriodEnd: new Date(Date.parse(T0) - 2 * 86_400_000),
    });
    const { sent, deliverMail } = recorder();
    await work(site, clock, services(deliverMail));
    expect(sent).toHaveLength(2);
    expect(countBy(await deliveriesOf(site.org.orgId, announcementId))).toEqual({ sent: 2 });
  });

  // AC3
  it("skips a revoked and an opted-out recipient at send time and gives their attempt back", async () => {
    const { site } = await activeSite("dispatch3d");
    const revoked = await newStaff(site.org, "warden", "all");
    const optedOut = await newStaff(site.org, "warden", "all");
    const kept = await newStaff(site.org, "warden", "all");
    const { announcementId } = await publish(site);
    await withTenant(
      site.org,
      async (tx) => {
        await tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(sql`${schema.memberships.id} = ${revoked.membershipId}`);
        await tx.insert(schema.notificationPreferences).values({
          orgId: site.org.orgId,
          userId: optedOut.userId,
          kind: "announcement",
          channel: "email",
          enabled: false,
        });
      },
      database,
    );
    const { sent, deliverMail } = recorder();
    await work(site, fakeClock(T0), services(deliverMail));
    const rows = await deliveriesOf(site.org.orgId, announcementId);
    const of = (userId: string) => rows.find((r) => r.user_id === userId)!;
    expect(of(revoked.userId)).toMatchObject({
      status: "skipped",
      error_code: "REVOKED",
      attempts: 0,
    });
    expect(of(optedOut.userId)).toMatchObject({
      status: "skipped",
      error_code: "OPTED_OUT",
      attempts: 0,
    });
    expect(of(kept.userId)).toMatchObject({ status: "sent", attempts: 1 });
    expect(sent.map((m) => m.to)).toEqual([`${kept.userId}@inventory.example`]);
  });
});
