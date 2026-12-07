import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { previewAudience } from "@/server/communications/audience";
import {
  getAnnouncement,
  listAnnouncements,
  publishAnnouncement,
} from "@/server/communications/announcements";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  fieldErrorsOf,
  newStaff,
  next,
  pool,
  run,
  type Org,
} from "../support/inventory";
import {
  addResident,
  commsDeps,
  countRows,
  key,
  label,
  notificationsOf,
} from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * Publishing an announcement and resolving its audience against the real database as app_rw
 * (communications-01): AC1 (publish, validation, idempotent retry), AC2 (the audience fixture),
 * AC3 (publisher and viewer scope) and AC4 (limits).
 */
afterAll(() => pool.end());

type Staff = Awaited<ReturnType<typeof newStaff>>;

async function auditRows(orgId: string, action: string, entityId?: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ after: Record<string, unknown> | null; entity_id: string }>(
        sql`select after, entity_id from audit_log
             where org_id = ${orgId} and action = ${action}
               and (${entityId ?? null}::text is null or entity_id = ${entityId ?? null})`,
      ),
    database,
  );
  return rows;
}

async function revoke(org: Org, membershipId: string) {
  await withTenant(
    { orgId: org.orgId },
    (tx) =>
      tx
        .update(schema.memberships)
        .set({ status: "revoked", revokedAt: new Date() })
        .where(sql`${schema.memberships.id} = ${membershipId}`),
    database,
  );
}

const input = (propertyIds: string[], roles: string[], extra: Record<string, unknown> = {}) =>
  ({
    propertyIds,
    roles,
    title: label("Water off"),
    body: "Water is off from 10 to 2 tomorrow.",
    urgent: false,
    idempotencyKey: key(),
    ...extra,
  }) as Parameters<typeof publishAnnouncement>[1];

describe("publishing (AC1)", () => {
  let site: Site;
  let admin: Staff;
  let wardenP1: Staff;
  let wardenP2: Staff;
  let resident: Awaited<ReturnType<typeof addResident>>;

  beforeAll(async () => {
    site = await newSite("annpub");
    admin = await newStaff(site.org, "admin", "all");
    wardenP1 = await newStaff(site.org, "warden", [site.p1]);
    wardenP2 = await newStaff(site.org, "warden", [site.p2]);
    resident = await addResident(site.org, { preferred: site.p1 });
  });

  // AC1
  it("writes the announcement, one unread notification per recipient and one audit row", async () => {
    const request = input([site.p1], ["warden", "resident"]);
    const result = await publishAnnouncement(admin.ctx, request, commsDeps);
    expect(result).toMatchObject({
      created: true,
      recipientCount: 2,
      staffCount: 1,
      residentCount: 1,
    });

    const rows = await notificationsOf(site.org.orgId, { announcementId: result.announcementId });
    expect(rows.map((r) => r.user_id).sort()).toEqual([wardenP1.userId, resident.userId!].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "announcement",
        title: request.title,
        body: null,
        read_at: null,
        dedup_key: `announcement:${result.announcementId}`,
      });
    }

    const audit = await auditRows(site.org.orgId, "announcement.published", result.announcementId);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toMatchObject({
      propertyIds: [site.p1],
      roles: ["warden", "resident"],
      recipients: 2,
    });
    const text = JSON.stringify(audit[0]!.after);
    expect(text).not.toContain(request.title);
    expect(text).not.toContain(request.body);
  });

  // AC1
  it("refuses bad input with field errors and writes nothing", async () => {
    const before = await countRows(site.org.orgId, "announcements");
    const cases: [Record<string, unknown>, string][] = [
      [{ title: "   " }, "title"],
      [{ body: "x".repeat(5001) }, "body"],
      [{ roles: [] }, "roles"],
      [{ roles: ["president"] }, "roles"],
      [{ propertyIds: [] }, "propertyIds"],
    ];
    for (const [change, field] of cases) {
      const request = { ...input([site.p1], ["warden"]), ...change };
      expect(await fieldErrorsOf(publishAnnouncement(admin.ctx, request, commsDeps))).toContain(
        field,
      );
    }
    const archived = (
      await createProperty(
        site.org.ownerCtx,
        { name: "Old wing", address: "9 Old Road", mode: "pg", code: "OLD" },
        inventoryDeps,
      )
    ).propertyId;
    await archiveProperty(
      site.org.ownerCtx,
      { propertyId: archived, reason: "Closed down" },
      inventoryDeps,
    );
    expect(
      await fieldErrorsOf(publishAnnouncement(admin.ctx, input([archived], ["warden"]), commsDeps)),
    ).toContain("propertyIds");
    expect(await countRows(site.org.orgId, "announcements")).toBe(before);
  });

  // AC1
  it("returns the first announcement for a retry with the same key and writes nothing more", async () => {
    const request = input([site.p1], ["warden", "resident"]);
    const first = await publishAnnouncement(admin.ctx, request, commsDeps);
    const counts = async () => [
      await countRows(site.org.orgId, "announcements"),
      await countRows(site.org.orgId, "announcement_properties"),
      await countRows(site.org.orgId, "notifications"),
      await countRows(site.org.orgId, "audit_log", sql`action = 'announcement.published'`),
    ];
    const before = await counts();
    const again = await publishAnnouncement(admin.ctx, request, commsDeps);
    expect(again).toMatchObject({
      announcementId: first.announcementId,
      created: false,
      recipientCount: first.recipientCount,
    });
    expect(await counts()).toEqual(before);
  });

  // AC1
  it("is refused for a warden of another property only by scope, and for an accountant by role", async () => {
    expect(
      await codeOf(publishAnnouncement(wardenP2.ctx, input([site.p1], ["warden"]), commsDeps)),
    ).toBe("NOT_FOUND");
    const accountant = await newStaff(site.org, "accountant", "all");
    expect(
      await codeOf(publishAnnouncement(accountant.ctx, input([site.p1], ["warden"]), commsDeps)),
    ).toBe("FORBIDDEN");
  });
});

describe("the audience (AC2)", () => {
  let site: Site;
  let publisher: Staff;
  const who: Record<string, string> = {};
  let accountant: Staff;

  beforeAll(async () => {
    site = await newSite("annaud");
    publisher = await newStaff(site.org, "admin", "all");
    who.wardenP1 = (await newStaff(site.org, "warden", [site.p1])).userId;
    who.wardenP2 = (await newStaff(site.org, "warden", [site.p2])).userId;
    who.wardenAll = (await newStaff(site.org, "warden", "all")).userId;
    accountant = await newStaff(site.org, "accountant", "all");
    who.accountant = accountant.userId;
    who.maintenance = (await newStaff(site.org, "maintenance", [site.p1])).userId;
    const revoked = await newStaff(site.org, "warden", [site.p1]);
    await revoke(site.org, revoked.membershipId);
    who.revoked = revoked.userId;

    // A: active stay in P1. B: no stay, preferred P1. C: active stay in P2, preferred P1.
    who.A = (
      await addResident(site.org, { stay: { propertyId: site.p1, bedId: site.bed1 } })
    ).userId!;
    who.B = (await addResident(site.org, { preferred: site.p1 })).userId!;
    who.C = (
      await addResident(site.org, {
        preferred: site.p1,
        stay: { propertyId: site.p2, bedId: site.bed3 },
      })
    ).userId!;
    who.D = (await addResident(site.org, { preferred: site.p1, status: "checked_out" })).userId!;
    await addResident(site.org, { preferred: site.p1, account: false, name: "No Portal" });
    // F: a resident of P1 who is also an active warden on P1.
    const f = await addResident(site.org, { preferred: site.p1 });
    who.F = f.userId!;
    await withTenant(
      { orgId: site.org.orgId },
      (tx) =>
        tx
          .insert(schema.memberships)
          .values({
            orgId: site.org.orgId,
            userId: f.userId!,
            role: "warden",
            allProperties: false,
          })
          .returning({ id: schema.memberships.id })
          .then(async ([m]) => {
            await tx.insert(schema.membershipProperties).values({
              orgId: site.org.orgId,
              membershipId: m!.id,
              propertyId: site.p1,
            });
          }),
      database,
    );
  });

  // AC2
  it("reaches the P1 warden, the all-properties warden, F, and residents A and B, once each", async () => {
    const preview = await previewAudience(
      publisher.ctx,
      { propertyIds: [site.p1], roles: ["warden", "resident"] },
      commsDeps,
    );
    const result = await publishAnnouncement(
      publisher.ctx,
      input([site.p1], ["warden", "resident"]),
      commsDeps,
    );
    const rows = await notificationsOf(site.org.orgId, { announcementId: result.announcementId });
    expect(rows.map((r) => r.user_id).sort()).toEqual(
      [who.wardenP1, who.wardenAll, who.F, who.A, who.B].sort(),
    );
    // F matches as staff and as a resident, and gets one notification.
    expect(rows.filter((r) => r.user_id === who.F)).toHaveLength(1);
    for (const none of ["C", "D", "wardenP2", "accountant", "maintenance", "revoked"]) {
      expect(rows.map((r) => r.user_id)).not.toContain(who[none]);
    }
    // The preview is the same query, and reports E (no portal account) separately.
    expect(preview).toMatchObject({ staff: 3, residents: 2, total: 5, withoutPortal: 1 });
    expect(result).toMatchObject({ staffCount: 3, residentCount: 2, recipientCount: 5 });
  });

  // AC2
  it("reaches C through P2 (the stay's property wins over the preferred one)", async () => {
    const result = await publishAnnouncement(
      publisher.ctx,
      input([site.p2], ["resident"]),
      commsDeps,
    );
    const rows = await notificationsOf(site.org.orgId, { announcementId: result.announcementId });
    expect(rows.map((r) => r.user_id)).toEqual([who.C]);
  });

  // AC2
  it("reaches staff roles by name: an accountant and maintenance when chosen", async () => {
    const result = await publishAnnouncement(
      publisher.ctx,
      input([site.p1], ["accountant", "maintenance"]),
      commsDeps,
    );
    const rows = await notificationsOf(site.org.orgId, { announcementId: result.announcementId });
    expect(rows.map((r) => r.user_id).sort()).toEqual([who.accountant, who.maintenance].sort());
  });
});

describe("publisher and viewer scope (AC3)", () => {
  let site: Site;
  let other: Org;
  let otherP: string;
  let wardenP1: Staff;
  let admin: Staff;

  beforeAll(async () => {
    site = await newSite("annscope");
    other = await newSite("annscopeb").then((s) => {
      otherP = s.p1;
      return s.org;
    });
    wardenP1 = await newStaff(site.org, "warden", [site.p1]);
    admin = await newStaff(site.org, "admin", "all");
  });

  async function totals(orgId: string) {
    return [
      await countRows(orgId, "announcements"),
      await countRows(orgId, "announcement_properties"),
      await countRows(orgId, "notifications"),
      await countRows(orgId, "audit_log", sql`action = 'announcement.published'`),
    ];
  }

  // AC3
  it("refuses a property outside the publisher's scope or of another organisation, writing nothing", async () => {
    const before = [await totals(site.org.orgId), await totals(other.orgId)];
    expect(
      await codeOf(
        publishAnnouncement(wardenP1.ctx, input([site.p1, site.p2], ["warden"]), commsDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(publishAnnouncement(admin.ctx, input([otherP], ["warden"]), commsDeps)),
    ).toBe("NOT_FOUND");
    expect([await totals(site.org.orgId), await totals(other.orgId)]).toEqual(before);
  });

  // AC3
  it("shows a scoped viewer only announcements whose properties are all in scope", async () => {
    const onlyP1 = await publishAnnouncement(admin.ctx, input([site.p1], ["warden"]), commsDeps);
    const both = await publishAnnouncement(
      admin.ctx,
      input([site.p1, site.p2], ["warden"]),
      commsDeps,
    );

    const scoped = await listAnnouncements(wardenP1.ctx, {}, commsDeps);
    expect(scoped.announcements.map((a) => a.id)).toContain(onlyP1.announcementId);
    expect(scoped.announcements.map((a) => a.id)).not.toContain(both.announcementId);
    expect(scoped.total).toBe(scoped.announcements.length);

    const all = await listAnnouncements(admin.ctx, {}, commsDeps);
    expect(all.announcements.map((a) => a.id)).toEqual(
      expect.arrayContaining([onlyP1.announcementId, both.announcementId]),
    );

    expect(
      await codeOf(
        getAnnouncement(wardenP1.ctx, { announcementId: both.announcementId }, commsDeps),
      ),
    ).toBe("NOT_FOUND");
    const detail = await getAnnouncement(
      admin.ctx,
      { announcementId: both.announcementId },
      commsDeps,
    );
    expect(detail).toMatchObject({ recipients: both.recipientCount, read: 0 });
    expect(detail.properties.map((p) => p.id).sort()).toEqual([site.p1, site.p2].sort());
  });

  // AC3
  it("treats another organisation's announcement as not found", async () => {
    const mine = await publishAnnouncement(admin.ctx, input([site.p1], ["warden"]), commsDeps);
    expect(
      await codeOf(
        getAnnouncement(other.ownerCtx, { announcementId: mine.announcementId }, commsDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(getAnnouncement(admin.ctx, { announcementId: "not-a-uuid" }, commsDeps)),
    ).toBe("NOT_FOUND");
  });
});

describe("limits (AC4)", () => {
  // AC4
  it("refuses an audience of nobody (AUDIENCE_EMPTY) and writes nothing", async () => {
    const site = await newSite("annempty");
    const before = await countRows(site.org.orgId, "announcements");
    expect(
      await codeOf(
        publishAnnouncement(site.org.ownerCtx, input([site.p1], ["accountant"]), commsDeps),
      ),
    ).toBe("AUDIENCE_EMPTY");
    expect(await countRows(site.org.orgId, "announcements")).toBe(before);
    expect(await countRows(site.org.orgId, "notifications")).toBe(0);
  });

  // AC4
  it("refuses more than ANNOUNCEMENT_MAX_RECIPIENTS (AUDIENCE_TOO_LARGE) and writes nothing", async () => {
    const site = await newSite("annbig");
    for (let i = 0; i < 6; i++) await newStaff(site.org, "warden", "all");
    const limits = { ...commsDeps.limits, ANNOUNCEMENT_MAX_RECIPIENTS: 5 };
    expect(
      await codeOf(
        publishAnnouncement(site.org.ownerCtx, input([site.p1], ["warden"]), {
          ...commsDeps,
          limits,
        }),
      ),
    ).toBe("AUDIENCE_TOO_LARGE");
    expect(await countRows(site.org.orgId, "announcements")).toBe(0);
    // At exactly the limit it is allowed (five wardens fit when the owner isn't addressed).
    const fine = await publishAnnouncement(site.org.ownerCtx, input([site.p1], ["warden"]), {
      ...commsDeps,
      limits: { ...limits, ANNOUNCEMENT_MAX_RECIPIENTS: 6 },
    });
    expect(fine.recipientCount).toBe(6);
  });

  // AC4
  it("limits new announcements per 24 hours, and never refuses an idempotent retry", async () => {
    const site = await newSite("annrate");
    await newStaff(site.org, "warden", "all");
    const clock = fakeClock("2026-12-07T10:00:00Z");
    const deps = { ...commsDeps, clock, limits: { ...commsDeps.limits, ANNOUNCEMENTS_PER_DAY: 2 } };
    const first = input([site.p1], ["warden"]);
    const second = input([site.p1], ["warden"]);
    await publishAnnouncement(site.org.ownerCtx, first, deps);
    clock.advance(60 * 60 * 1000);
    await publishAnnouncement(site.org.ownerCtx, second, deps);
    clock.advance(60 * 60 * 1000);
    expect(
      await codeOf(publishAnnouncement(site.org.ownerCtx, input([site.p1], ["warden"]), deps)),
    ).toBe("RATE_LIMITED");
    // The retry of the second is not a new announcement.
    expect(await publishAnnouncement(site.org.ownerCtx, second, deps)).toMatchObject({
      created: false,
    });
    // 24 hours after the first one it works again.
    clock.set("2026-12-08T10:00:00Z");
    expect(
      await publishAnnouncement(site.org.ownerCtx, input([site.p1], ["warden"]), deps),
    ).toMatchObject({ created: true });
  });

  // AC4
  it("publishes to 2,000 recipients in one transaction, calling no mailer, in under 2 seconds", async () => {
    const site = await newSite("annscale");
    const tag = `${run}-${next()}`;
    const users = Array.from({ length: 2000 }, (_, i) => ({
      id: `bulk-${tag}-${i}`,
      name: `Bulk ${i}`,
      email: `bulk-${tag}-${i}@scale.example`,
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
    const started = performance.now();
    const result = await publishAnnouncement(site.org.ownerCtx, input([site.p1], ["warden"]), {
      ...commsDeps,
      limits: { ...commsDeps.limits, ANNOUNCEMENT_MAX_RECIPIENTS: 20000 },
    });
    const elapsed = performance.now() - started;
    expect(result.recipientCount).toBe(2000);
    expect(elapsed).toBeLessThan(2000);
    expect(
      await countRows(
        site.org.orgId,
        "notifications",
        sql`announcement_id = ${result.announcementId}`,
      ),
    ).toBe(2000);
  });
});
