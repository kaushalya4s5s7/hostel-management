import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { publishAnnouncement } from "@/server/communications/announcements";
import {
  cancelScheduledAnnouncement,
  listScheduledAnnouncements,
  scheduleAnnouncement,
} from "@/server/communications/scheduled";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import { runJobs } from "@/server/jobs";
import type { JobServices } from "@/server/jobs/registry";
import {
  codeOf,
  ctxOf,
  database,
  fieldErrorsOf,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import {
  addResident,
  commsDeps,
  countRows,
  jobsOf,
  key,
  label,
  notificationsOf,
} from "../support/communications";
import { newResidentAccount, newSite, type Site } from "../support/maintenance";

/**
 * Scheduled announcements (communications-part-2-04): AC11 (scheduling, limits, scope), AC12 (the
 * publish at the time and its refusals).
 */
afterAll(() => pool.end());

const NOW = "2027-03-01T10:00:00Z";
const hours = (n: number) => new Date(Date.parse(NOW) + n * 3_600_000).toISOString();
const JOB = "communications.publish_scheduled";

const deps = (clock: FakeClock, extra: Record<string, unknown> = {}) => ({
  ...commsDeps,
  clock,
  limits: { ...commsDeps.limits, ANNOUNCEMENT_SCHEDULE_MAX_DAYS: 30, ...extra },
});

const services: JobServices = {
  limits: {
    ANNOUNCEMENT_MAX_RECIPIENTS: 20000,
    JOB_MAX_ATTEMPTS: 5,
    GRACE_DAYS: 7,
    MAIL_DISPATCH_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 5,
  },
  deliverMail: async () => ({ ok: true, providerMessageId: "m" }),
  baseUrl: "http://127.0.0.1:3000",
};

const runner = (site: Site, at: string) =>
  runJobs({
    budgetMs: 60_000,
    orgId: site.org.orgId,
    clock: fakeClock(at),
    database,
    limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
    services,
    ensureDaily: false,
  });

async function activeSite(name: string) {
  const site = await newSite(name);
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
  return site;
}

function schedule(
  ctx: AuthzCtx,
  site: Site,
  extra: Record<string, unknown> = {},
  d = deps(fakeClock(NOW)),
) {
  return scheduleAnnouncement(
    ctx,
    {
      propertyIds: [site.p1],
      roles: ["resident"],
      title: label("Water off"),
      body: "Water is off from 10 to 2.",
      urgent: false,
      idempotencyKey: key(),
      publishAt: hours(24),
      ...extra,
    } as Parameters<typeof scheduleAnnouncement>[1],
    d,
  );
}

type Scheduled = {
  id: string;
  status: string;
  failure_code: string | null;
  announcement_id: string | null;
};
async function rowsOf(site: Site): Promise<Scheduled[]> {
  const { rows } = await withTenant(
    site.org,
    (tx) =>
      tx.execute<Scheduled>(
        sql`select id, status, failure_code, announcement_id from scheduled_announcements order by created_at, id`,
      ),
    database,
  );
  return rows;
}
const auditRows = async (site: Site, action: string) =>
  (
    await withTenant(
      site.org,
      (tx) =>
        tx.execute<{
          entity_id: string;
          actor_user_id: string | null;
          request_id: string | null;
          after: Record<string, unknown>;
        }>(
          sql`select entity_id, actor_user_id, request_id, after from audit_log where action = ${action} order by created_at`,
        ),
      database,
    )
  ).rows;

describe("scheduling an announcement (AC11)", () => {
  // AC11
  it("writes the row, the job and the audit row (no text) and changes nobody's inbox", async () => {
    const site = await activeSite("sched1");
    const warden = await newStaff(site.org, "warden", [site.p1]);
    const resident = await addResident(site.org, { preferred: site.p1 });
    const title = label("Secret title");
    const first = await schedule(warden.ctx, site, { title });
    expect(first.created).toBe(true);
    const rows = await rowsOf(site);
    expect(rows).toEqual([
      {
        id: first.scheduledAnnouncementId,
        status: "scheduled",
        failure_code: null,
        announcement_id: null,
      },
    ]);
    const jobs = await jobsOf(site.org.orgId, JOB);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: "queued",
      dedup_key: `scheduled_announcement:${first.scheduledAnnouncementId}`,
      payload: { scheduledAnnouncementId: first.scheduledAnnouncementId },
    });
    expect(new Date(jobs[0]!.run_after).toISOString()).toBe(
      new Date(hours(24)).toISOString().replace(/\.000Z$/, ".000Z"),
    );
    const audit = await auditRows(site, "announcement.scheduled");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entity_id: first.scheduledAnnouncementId,
      actor_user_id: warden.userId,
    });
    expect(JSON.stringify(audit[0])).not.toContain(title);
    expect(JSON.stringify(audit[0])).not.toContain("Water is off");
    expect(await notificationsOf(site.org.orgId, { userId: resident.userId! })).toHaveLength(0);
    expect(await countRows(site.org.orgId, "announcements")).toBe(0);
  });

  // AC11
  it("returns the first one for the same idempotency key and writes nothing", async () => {
    const site = await activeSite("sched2");
    const k = key();
    const a = await schedule(site.org.ownerCtx, site, { idempotencyKey: k });
    const b = await schedule(site.org.ownerCtx, site, { idempotencyKey: k });
    expect(b).toEqual({ scheduledAnnouncementId: a.scheduledAnnouncementId, created: false });
    expect(await rowsOf(site)).toHaveLength(1);
    expect(await jobsOf(site.org.orgId, JOB)).toHaveLength(1);
    expect(await auditRows(site, "announcement.scheduled")).toHaveLength(1);
  });

  // AC11
  it("refuses a publishAt in the past, under 5 minutes ahead or beyond 30 days", async () => {
    const site = await activeSite("sched3");
    const min = (n: number) => new Date(Date.parse(NOW) + n * 60_000).toISOString();
    for (const publishAt of [hours(-1), min(4), hours(31 * 24)]) {
      expect(await fieldErrorsOf(schedule(site.org.ownerCtx, site, { publishAt }))).toContain(
        "publishAt",
      );
    }
    expect(await codeOf(schedule(site.org.ownerCtx, site, { publishAt: min(6) }))).toBe("ok");
    expect(await codeOf(schedule(site.org.ownerCtx, site, { publishAt: hours(30 * 24) }))).toBe(
      "ok",
    );
    expect(await rowsOf(site)).toHaveLength(2);
  });

  // AC11
  it("answers NOT_FOUND for a property outside the scope or in another organisation", async () => {
    const site = await activeSite("sched4");
    const other = await activeSite("sched4b");
    const warden = await newStaff(site.org, "warden", [site.p1]);
    expect(await codeOf(schedule(warden.ctx, site, { propertyIds: [site.p2] }))).toBe("NOT_FOUND");
    expect(await codeOf(schedule(warden.ctx, site, { propertyIds: [other.p1] }))).toBe("NOT_FOUND");
    expect(await rowsOf(site)).toHaveLength(0);
    expect(await jobsOf(site.org.orgId, JOB)).toHaveLength(0);
  });

  // AC11
  it("shares the daily limit with published announcements, and a cancel frees the slot", async () => {
    const site = await activeSite("sched5");
    await addResident(site.org, { preferred: site.p1 });
    const d = deps(fakeClock(NOW), { ANNOUNCEMENTS_PER_DAY: 2 });
    await publishAnnouncement(
      site.org.ownerCtx,
      {
        propertyIds: [site.p1],
        roles: ["resident"],
        title: label("Now"),
        body: "Now",
        urgent: false,
        idempotencyKey: key(),
      },
      d,
    );
    const waiting = await schedule(site.org.ownerCtx, site, {}, d);
    expect(await codeOf(schedule(site.org.ownerCtx, site, {}, d))).toBe("RATE_LIMITED");
    expect(
      await codeOf(
        publishAnnouncement(
          site.org.ownerCtx,
          {
            propertyIds: [site.p1],
            roles: ["resident"],
            title: label("Again"),
            body: "Again",
            urgent: false,
            idempotencyKey: key(),
          },
          d,
        ),
      ),
    ).toBe("RATE_LIMITED");
    await cancelScheduledAnnouncement(
      site.org.ownerCtx,
      { scheduledAnnouncementId: waiting.scheduledAnnouncementId },
      d,
    );
    expect(await codeOf(schedule(site.org.ownerCtx, site, {}, d))).toBe("ok");
  });

  // AC11
  it("refuses accountant, maintenance and resident, and a read-only organisation", async () => {
    const site = await activeSite("sched6");
    const resident = await addResident(site.org, { preferred: site.p1 });
    for (const role of ["accountant", "maintenance"] as const) {
      const staff = await newStaff(site.org, role, "all");
      expect([role, await codeOf(schedule(staff.ctx, site))]).toEqual([role, "FORBIDDEN"]);
    }
    const portal = await newResidentAccount(site.org, site.p1, "Portal Person");
    expect(await codeOf(schedule(portal.ctx, site))).toBe("FORBIDDEN");
    expect(resident.userId).toBeTruthy();
    await setSubscription(site.org, { status: "read_only" });
    const owner = await ctxOf(site.org.ownerId, site.org.slug);
    expect(await codeOf(schedule(owner, site))).toBe("ORG_READ_ONLY");
    expect(
      await codeOf(
        cancelScheduledAnnouncement(owner, { scheduledAnnouncementId: randomUUID() }, commsDeps),
      ),
    ).toBe("ORG_READ_ONLY");
    expect(await rowsOf(site)).toHaveLength(0);
  });

  // AC11
  it("lists and cancels only schedules whose properties are all in the viewer's scope", async () => {
    const site = await activeSite("sched7");
    const wardenP1 = await newStaff(site.org, "warden", [site.p1]);
    const wardenP2 = await newStaff(site.org, "warden", [site.p2]);
    const both = await schedule(site.org.ownerCtx, site, { propertyIds: [site.p1, site.p2] });
    const onlyP1 = await schedule(site.org.ownerCtx, site, {});
    const d = deps(fakeClock(NOW));
    const listOf = async (ctx: AuthzCtx) =>
      (await listScheduledAnnouncements(ctx, {}, d)).scheduled.map((s) => s.id);
    expect(await listOf(wardenP1.ctx)).toEqual([onlyP1.scheduledAnnouncementId]);
    expect(await listOf(wardenP2.ctx)).toEqual([]);
    expect((await listOf(site.org.ownerCtx)).sort()).toEqual(
      [both.scheduledAnnouncementId, onlyP1.scheduledAnnouncementId].sort(),
    );
    expect(
      await codeOf(
        cancelScheduledAnnouncement(
          wardenP2.ctx,
          { scheduledAnnouncementId: both.scheduledAnnouncementId },
          d,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect((await rowsOf(site)).every((r) => r.status === "scheduled")).toBe(true);
    const page = await listScheduledAnnouncements(site.org.ownerCtx, {}, d);
    expect(page.scheduled[0]).toMatchObject({
      status: "scheduled",
      roles: ["resident"],
      publishAt: expect.any(Date),
    });
    expect(
      page.scheduled.find((s) => s.id === both.scheduledAnnouncementId)!.properties,
    ).toHaveLength(2);
  });
});

describe("the scheduled publish (AC12)", () => {
  // AC12
  it("publishes once at the time for the audience of that moment, as the scheduler", async () => {
    const site = await activeSite("pub1");
    const warden = await newStaff(site.org, "warden", [site.p1]);
    await addResident(site.org, { preferred: site.p1 });
    const { scheduledAnnouncementId: id } = await schedule(warden.ctx, site);

    // One minute before: nothing is written.
    await runner(site, new Date(Date.parse(hours(24)) - 60_000).toISOString());
    expect(await countRows(site.org.orgId, "announcements")).toBe(0);
    expect((await rowsOf(site))[0]!.status).toBe("scheduled");

    // A resident who arrived after scheduling is in the audience when it is sent.
    const late = await addResident(site.org, { preferred: site.p1 });
    await runner(site, hours(24));
    const [row] = await rowsOf(site);
    expect(row).toMatchObject({ id, status: "published", failure_code: null });
    expect(await countRows(site.org.orgId, "announcements")).toBe(1);
    const published = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{
          id: string;
          published_by_user_id: string;
          recipient_count: number;
          idempotency_key: string;
        }>(
          sql`select id, published_by_user_id, recipient_count, idempotency_key from announcements`,
        ),
      database,
    );
    expect(published.rows[0]).toMatchObject({
      id: row!.announcement_id,
      published_by_user_id: warden.userId,
      recipient_count: 2,
      idempotency_key: id,
    });
    expect(await notificationsOf(site.org.orgId, { userId: late.userId! })).toHaveLength(1);
    expect(await countRows(site.org.orgId, "notifications")).toBe(2);
    expect(await countRows(site.org.orgId, "email_deliveries")).toBe(2);
    const dispatch = await jobsOf(site.org.orgId, "communications.email_dispatch");
    expect(dispatch.map((j) => j.dedup_key)).toEqual([
      `email_dispatch:announcement:${row!.announcement_id}`,
    ]);
    const [job] = await jobsOf(site.org.orgId, JOB);
    const audit = await auditRows(site, "announcement.published");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_user_id: warden.userId,
      request_id: job!.id,
      after: { scheduledAnnouncementId: id },
    });

    // Running again writes nothing more.
    await runner(site, hours(25));
    expect(await countRows(site.org.orgId, "announcements")).toBe(1);
    expect(await countRows(site.org.orgId, "notifications")).toBe(2);
    expect(await auditRows(site, "announcement.published")).toHaveLength(1);
  });

  // AC12
  it("writes nothing for a cancelled one, and refuses a late cancel", async () => {
    const site = await activeSite("pub2");
    await addResident(site.org, { preferred: site.p1 });
    const d = deps(fakeClock(NOW));
    const cancelled = await schedule(site.org.ownerCtx, site);
    await cancelScheduledAnnouncement(
      site.org.ownerCtx,
      { scheduledAnnouncementId: cancelled.scheduledAnnouncementId },
      d,
    );
    expect(
      await cancelScheduledAnnouncement(
        site.org.ownerCtx,
        { scheduledAnnouncementId: cancelled.scheduledAnnouncementId },
        d,
      ),
    ).toEqual({ cancelled: false });
    expect(await auditRows(site, "announcement.schedule_cancelled")).toHaveLength(1);
    const kept = await schedule(site.org.ownerCtx, site);
    await runner(site, hours(24));
    expect(await countRows(site.org.orgId, "announcements")).toBe(1);
    const byId = Object.fromEntries((await rowsOf(site)).map((r) => [r.id, r.status]));
    expect(byId).toEqual({
      [cancelled.scheduledAnnouncementId]: "cancelled",
      [kept.scheduledAnnouncementId]: "published",
    });
    expect(
      await codeOf(
        cancelScheduledAnnouncement(
          site.org.ownerCtx,
          { scheduledAnnouncementId: kept.scheduledAnnouncementId },
          d,
        ),
      ),
    ).toBe("INVALID_TRANSITION");
  });

  /** A scheduled announcement by a fresh warden, with a resident in the audience. */
  async function refusalCase(name: string, audience = true) {
    const site = await activeSite(name);
    const warden = await newStaff(site.org, "warden", [site.p1]);
    if (audience) await addResident(site.org, { preferred: site.p1 });
    const { scheduledAnnouncementId: id } = await schedule(warden.ctx, site);
    return { site, warden, id };
  }

  async function expectRefused(site: Site, id: string, code: string) {
    await runner(site, hours(24));
    const [row] = await rowsOf(site);
    expect(row).toMatchObject({ id, status: "failed", failure_code: code, announcement_id: null });
    expect(await countRows(site.org.orgId, "announcements")).toBe(0);
    const audit = await auditRows(site, "announcement.schedule_failed");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_user_id: null, after: { failureCode: code } });
  }

  // AC12
  it("refuses when the scheduler was revoked", async () => {
    const { site, warden, id } = await refusalCase("ref1");
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update memberships set status = 'revoked', revoked_at = now()
                        where id = ${warden.membershipId}::uuid`),
      database,
    );
    await expectRefused(site, id, "PUBLISHER_NOT_ALLOWED");
  });

  // AC12
  it("refuses when the scheduler was rescoped away from the property", async () => {
    const { site, warden, id } = await refusalCase("ref2");
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update membership_properties set property_id = ${site.p2}::uuid
                        where membership_id = ${warden.membershipId}::uuid`),
      database,
    );
    await expectRefused(site, id, "PUBLISHER_NOT_ALLOWED");
  });

  // AC12
  it("refuses when a property was archived", async () => {
    const { site, id } = await refusalCase("ref3");
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(
          sql`update properties set status = 'archived', archived_at = now() where id = ${site.p1}::uuid`,
        ),
      database,
    );
    await expectRefused(site, id, "PROPERTY_ARCHIVED");
  });

  // AC12
  it("refuses when nobody is left in the audience", async () => {
    const { site, id } = await refusalCase("ref4", false);
    await expectRefused(site, id, "AUDIENCE_EMPTY");
  });

  // AC12
  it("refuses in a read-only and in a closed organisation", async () => {
    const readOnly = await refusalCase("ref5");
    await setSubscription(readOnly.site.org, { status: "read_only" });
    await expectRefused(readOnly.site, readOnly.id, "ORG_READ_ONLY");
    const closed = await refusalCase("ref6");
    await setSubscription(closed.site.org, { status: "closed" });
    await expectRefused(closed.site, closed.id, "ORG_CLOSED");
  });
});

describe("export and purge of scheduled announcements (AC15)", () => {
  // AC15
  it("is in the export registry: every column classified, the key omitted, text personal, purge anonymises", async () => {
    const { EXPORT_REGISTRY } = await import("@/server/export/registry");
    const entry = EXPORT_REGISTRY.find((e) => e.table === "scheduled_announcements")!;
    expect(entry).toBeDefined();
    expect(entry.file).toBe("scheduled_announcements.csv");
    expect(Object.keys(entry.omit)).toEqual(["idempotency_key"]);
    expect(entry.omit.idempotency_key).toMatch(/\S/);
    expect([...entry.personal].sort()).toEqual(["body", "title"]);
    expect(entry.purge).toEqual({ kind: "anonymise", set: { title: "Removed", body: "Removed" } });
    const { rows } = await database.execute<{ column_name: string }>(sql`
      select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'scheduled_announcements'`);
    const classified = [...entry.columns, ...Object.keys(entry.omit)].sort();
    expect(classified).toEqual(rows.map((r) => r.column_name).sort());
  });

  // AC15
  it("refuses an ordinary tenant session writing 'Removed' into title or body", async () => {
    const site = await activeSite("exflag");
    const { scheduledAnnouncementId: id } = await schedule(site.org.ownerCtx, site);
    for (const set of [
      "title = 'Removed'",
      "body = 'Removed'",
      "title = 'Removed', body = 'Removed'",
    ]) {
      const error = await withTenant(
        site.org,
        (tx) =>
          tx.execute(
            sql`update scheduled_announcements set ${sql.raw(set)} where id = ${id}::uuid`,
          ),
        database,
      ).then(
        () => "ok",
        (e: Error) => String((e.cause as Error | undefined)?.message ?? e.message),
      );
      expect(error).toMatch(/never changes/);
    }
  });

  // AC15
  it("purge overwrites title and body with 'Removed' and changes nothing else", async () => {
    const site = await activeSite("expurge");
    const { scheduledAnnouncementId: id } = await schedule(site.org.ownerCtx, site, {
      title: label("Private title"),
      body: "Private body text",
    });
    const read = async () =>
      (
        await withTenant(
          site.org,
          (tx) =>
            tx.execute<Record<string, unknown>>(
              sql`select * from scheduled_announcements where id = ${id}::uuid`,
            ),
          database,
        )
      ).rows[0]!;
    const before = await read();
    const { createLocalStorage } = await import("@/server/files/local");
    const { requestClosure } = await import("@/server/subscriptions");
    const { purgeOrganisation } = await import("@/server/platform");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const storage = createLocalStorage({
      dir: mkdtempSync(join(tmpdir(), "hostel-sched-")),
      secret: "test-only-secret-0123456789abcdef-sched",
    });
    await requestClosure(
      await ctxOf(site.org.ownerId, site.org.slug),
      { confirmSlug: site.org.slug },
      {
        database,
        clock: fakeClock("2026-01-01T00:00:00Z"),
        limits: { CLOSURE_RETENTION_DAYS: 30 },
      },
    );
    await purgeOrganisation(
      {
        userId: `platform-sched-${site.org.slug}`,
        sessionId: "s",
        name: "Operator",
        email: "operator@platform.example",
        roles: ["platform_admin"],
      },
      { orgId: site.org.orgId, confirmSlug: site.org.slug },
      { database, storage, clock: fakeClock("2026-06-01T00:00:00Z") },
    );
    const after = await read();
    // The purge's own audit row exists.
    const purged = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from audit_log where action = 'org.purged'`,
        ),
      database,
    );
    expect(purged.rows[0]!.n).toBe(1);
    expect(after.title).toBe("Removed");
    expect(after.body).toBe("Removed");
    const withoutText = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).filter(([name]) => name !== "title" && name !== "body"),
      );
    expect(withoutText(after)).toEqual(withoutText(before));
  });
});
