import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { publishAnnouncement } from "@/server/communications/announcements";
import {
  getNotification,
  listInbox,
  markNotificationsRead,
  unreadCount,
} from "@/server/communications/inbox";
import { withTenant } from "@/server/db/tenant";
import {
  codeOf,
  database,
  fieldErrorsOf,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import { addResident, commsDeps, label, notificationsOf } from "../support/communications";
import { newSite, type Site } from "../support/maintenance";

/**
 * The inbox against the real database as app_rw (communications-01, AC5): paging, the unread
 * filter and count, marking read by ids and all, foreign ids, two organisations, and a
 * read-only organisation.
 */
afterAll(() => pool.end());

type Staff = Awaited<ReturnType<typeof newStaff>>;

/** `count` notifications for a user, oldest first (titles N 1 … N count), all unread. */
async function seed(orgId: string, userId: string, count: number, prefix = "Note") {
  await withTenant(
    { orgId },
    (tx) =>
      tx.execute(sql`
        insert into notifications (org_id, user_id, kind, title, dedup_key, created_at)
        select ${orgId}::uuid, ${userId}, 'ticket_update', ${prefix} || ' ' || g, ${randomUUID()} || g::text,
               '2026-12-01T00:00:00Z'::timestamptz + (g || ' minutes')::interval
          from generate_series(1, ${count}) g`),
    database,
  );
}

describe("the inbox (AC5)", () => {
  let site: Site;
  let warden: Staff;

  beforeAll(async () => {
    site = await newSite("inbox");
    warden = await newStaff(site.org, "warden", [site.p1]);
    await seed(site.org.orgId, warden.userId, 45);
  });

  // AC5
  it("lists the caller's notifications newest first, 20 to a page, with the unread count", async () => {
    const first = await listInbox(warden.ctx, {}, commsDeps);
    expect(first).toMatchObject({ page: 1, pageSize: 20, total: 45, unread: 45 });
    expect(first.items).toHaveLength(20);
    expect(first.items[0]!.title).toBe("Note 45");
    const third = await listInbox(warden.ctx, { page: 3 }, commsDeps);
    expect(third.items.map((i) => i.title)).toEqual([
      "Note 5",
      "Note 4",
      "Note 3",
      "Note 2",
      "Note 1",
    ]);
    expect(await unreadCount(warden.ctx, commsDeps)).toBe(45);
  });

  // AC5
  it("shows another member's notifications to nobody else, and caps the unread count at 100", async () => {
    const other = await newStaff(site.org, "warden", [site.p1]);
    expect((await listInbox(other.ctx, {}, commsDeps)).total).toBe(0);
    await seed(site.org.orgId, other.userId, 130);
    expect(await unreadCount(other.ctx, commsDeps)).toBe(100);
  });

  // AC5
  it("narrows to unread with 'Unread only', and the count follows what was read", async () => {
    const member = await newStaff(site.org, "maintenance", [site.p1]);
    await seed(site.org.orgId, member.userId, 5);
    const all = await listInbox(member.ctx, {}, commsDeps);
    await markNotificationsRead(
      member.ctx,
      { ids: all.items.slice(0, 2).map((i) => i.id) },
      commsDeps,
    );
    const unread = await listInbox(member.ctx, { unreadOnly: true }, commsDeps);
    expect(unread.items).toHaveLength(3);
    expect(unread.total).toBe(3);
    expect(unread.items.every((i) => !i.read)).toBe(true);
    expect(await unreadCount(member.ctx, commsDeps)).toBe(3);
  });
});

describe("marking read (AC5)", () => {
  let site: Site;
  let member: Staff;
  let rival: Staff;
  const clock = fakeClock("2026-12-07T10:00:00Z");
  const deps = { ...commsDeps, clock };

  beforeAll(async () => {
    site = await newSite("inboxread");
    member = await newStaff(site.org, "warden", "all");
    rival = await newStaff(site.org, "warden", "all");
    await seed(site.org.orgId, member.userId, 6);
    await seed(site.org.orgId, rival.userId, 2, "Rival");
  });

  const readAts = async (userId: string) =>
    (await notificationsOf(site.org.orgId, { userId })).map((n) =>
      n.read_at === null ? null : String(n.read_at),
    );

  // AC5
  it("marks the given ids read and keeps the first read_at when repeated", async () => {
    const [a, b] = (await listInbox(member.ctx, {}, deps)).items;
    expect(await markNotificationsRead(member.ctx, { ids: [a!.id, b!.id] }, deps)).toEqual({
      marked: 2,
    });
    const first = await readAts(member.userId);
    clock.advance(60_000);
    expect(await markNotificationsRead(member.ctx, { ids: [a!.id, b!.id] }, deps)).toEqual({
      marked: 0,
    });
    expect(await readAts(member.userId)).toEqual(first);
    expect(first.filter(Boolean)).toHaveLength(2);
  });

  // AC5
  it("marks all of the caller's notifications in this organisation, and none of another's", async () => {
    const other = await newSite("inboxreadb");
    await seed(other.org.orgId, member.userId, 3, "Elsewhere");
    expect(await markNotificationsRead(member.ctx, { all: true }, deps)).toEqual({ marked: 4 });
    expect((await readAts(member.userId)).every(Boolean)).toBe(true);
    const elsewhere = await notificationsOf(other.org.orgId, { userId: member.userId });
    expect(elsewhere.every((n) => n.read_at === null)).toBe(true);
    // Nobody else's were touched.
    expect((await readAts(rival.userId)).every((x) => x === null)).toBe(true);
    const again = await markNotificationsRead(member.ctx, { all: true }, deps);
    expect(again).toEqual({ marked: 0 });
  });

  // AC5
  it("refuses an id of another user or organisation with NOT_FOUND and changes nothing", async () => {
    const mine = (await listInbox(rival.ctx, {}, deps)).items[0]!;
    const theirs = (await notificationsOf(site.org.orgId, { userId: member.userId }))[0]!;
    const before = [await readAts(rival.userId), await readAts(member.userId)];
    expect(
      await codeOf(markNotificationsRead(rival.ctx, { ids: [mine.id, theirs.id] }, deps)),
    ).toBe("NOT_FOUND");
    expect(await codeOf(markNotificationsRead(rival.ctx, { ids: [randomUUID()] }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(markNotificationsRead(rival.ctx, { ids: ["nope"] }, deps))).toBe(
      "NOT_FOUND",
    );
    // Another organisation's owner can't reach it either.
    const foreign = await newSite("inboxreadc");
    expect(
      await codeOf(markNotificationsRead(foreign.org.ownerCtx, { ids: [theirs.id] }, deps)),
    ).toBe("NOT_FOUND");
    expect([await readAts(rival.userId), await readAts(member.userId)]).toEqual(before);
  });

  // AC5
  it("refuses more than 100 ids, and no ids, as a validation error", async () => {
    const ids = Array.from({ length: 101 }, () => randomUUID());
    expect(await fieldErrorsOf(markNotificationsRead(member.ctx, { ids }, deps))).toBeTruthy();
    expect(await fieldErrorsOf(markNotificationsRead(member.ctx, { ids: [] }, deps))).toBeTruthy();
  });

  // AC5
  it("opens a notification, shows an announcement's text and marks it read", async () => {
    const announcement = await publishAnnouncement(
      site.org.ownerCtx,
      {
        propertyIds: [site.p1],
        roles: ["warden"],
        title: label("Lift"),
        body: "The lift is out of order.\nUse the stairs.",
        urgent: false,
        idempotencyKey: randomUUID(),
      },
      deps,
    );
    const note = (
      await notificationsOf(site.org.orgId, {
        announcementId: announcement.announcementId,
        userId: rival.userId,
      })
    )[0]!;
    const opened = await getNotification(rival.ctx, { notificationId: note.id }, deps);
    expect(opened).toMatchObject({
      kind: "announcement",
      body: "The lift is out of order.\nUse the stairs.",
    });
    const after = (await notificationsOf(site.org.orgId, { userId: rival.userId })).find(
      (n) => n.id === note.id,
    )!;
    expect(after.read_at).not.toBeNull();
    expect(await codeOf(getNotification(member.ctx, { notificationId: note.id }, deps))).toBe(
      "NOT_FOUND",
    );
  });
});

describe("a read-only organisation (AC5)", () => {
  // AC5
  it("still lists, counts and marks read, while publishing is refused", async () => {
    const site = await newSite("inboxro");
    const warden = await newStaff(site.org, "warden", "all");
    await seed(site.org.orgId, warden.userId, 3);
    await setSubscription(site.org, { status: "read_only" });
    const readOnly = await newStaff(site.org, "warden", "all");
    await seed(site.org.orgId, readOnly.userId, 3);
    const resident = await addResident(site.org, { preferred: site.p1 });
    await seed(site.org.orgId, resident.userId!, 2);

    for (const ctx of [readOnly.ctx]) {
      expect((await listInbox(ctx, {}, commsDeps)).total).toBe(3);
      expect(await unreadCount(ctx, commsDeps)).toBe(3);
      expect(await markNotificationsRead(ctx, { all: true }, commsDeps)).toEqual({ marked: 3 });
      expect(await unreadCount(ctx, commsDeps)).toBe(0);
    }
    expect(
      await codeOf(
        publishAnnouncement(
          readOnly.ctx,
          {
            propertyIds: [site.p1],
            roles: ["warden"],
            title: "x",
            body: "y",
            urgent: false,
            idempotencyKey: randomUUID(),
          },
          commsDeps,
        ),
      ),
    ).toBe("ORG_READ_ONLY");
  });
});

// resident-portal-04 (AC13, A144)
describe("the announcements filter (AC13)", () => {
  /** Notifications of mixed kinds for a user: 25 announcements, 3 urgent, 6 other kinds. */
  async function seedKinds(orgId: string, userId: string) {
    await withTenant(
      { orgId },
      (tx) =>
        tx.execute(sql`
          insert into notifications (org_id, user_id, kind, title, dedup_key, created_at, read_at)
          select ${orgId}::uuid, ${userId},
                 case when g <= 25 then 'announcement'
                      when g <= 28 then 'announcement_urgent'
                      else 'ticket_update' end,
                 'Mixed ' || g, ${randomUUID()} || g::text,
                 '2026-12-01T00:00:00Z'::timestamptz + (g || ' minutes')::interval,
                 case when g % 2 = 0 then '2026-12-02T00:00:00Z'::timestamptz else null end
            from generate_series(1, 34) g`),
      database,
    );
  }

  // AC13
  it("lists only announcement kinds, 20 to a page, for a staff member", async () => {
    const site = await newSite("inboxfilter");
    const member = await newStaff(site.org, "warden", [site.p1]);
    await seedKinds(site.org.orgId, member.userId);
    const first = await listInbox(member.ctx, { filter: "announcements" }, commsDeps);
    expect(first.total).toBe(28);
    expect(first.items).toHaveLength(20);
    expect(first.items.every((i) => ["announcement", "announcement_urgent"].includes(i.kind))).toBe(
      true,
    );
    const second = await listInbox(member.ctx, { filter: "announcements", page: 2 }, commsDeps);
    expect(second.items).toHaveLength(8);
    // The unread count is whatever the filter.
    expect(first.unread).toBe(17);
  });

  // AC13
  it("combines with unread only, and never shows another user's or organisation's", async () => {
    const site = await newSite("inboxfilter2");
    const member = await newStaff(site.org, "warden", [site.p1]);
    const rival = await newStaff(site.org, "warden", [site.p1]);
    await seedKinds(site.org.orgId, member.userId);
    await seedKinds(site.org.orgId, rival.userId);
    const unread = await listInbox(
      member.ctx,
      { filter: "announcements", unreadOnly: true },
      commsDeps,
    );
    expect(unread.total).toBe(14);
    expect(unread.items.every((i) => !i.read)).toBe(true);
    const other = await newSite("inboxfilter3");
    const outsider = await newStaff(other.org, "warden", [other.p1]);
    expect((await listInbox(outsider.ctx, { filter: "announcements" }, commsDeps)).total).toBe(0);
  });
});
