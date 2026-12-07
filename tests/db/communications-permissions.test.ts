import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { managementNav, PORTAL_NAV } from "@/components/shell/nav-items";
import {
  getAnnouncement,
  listAnnouncements,
  publishAnnouncement,
} from "@/server/communications/announcements";
import { previewAudience } from "@/server/communications/audience";
import {
  deliverySummary,
  listFailures,
  retryFailedEmails,
  sendAnnouncementEmails,
} from "@/server/communications/deliveries";
import { listInbox, markNotificationsRead, unreadCount } from "@/server/communications/inbox";
import { listPreferences, setNotificationPreference } from "@/server/communications/preferences";
import { roleAllows } from "@/server/identity";
import { isWrite, PERMISSION_KIND, SUPPORT_VIEW_PERMISSIONS } from "@/server/identity/permissions";
import { ORG_ROLES } from "@/lib/roles";
import { codeOf, newStaff, pool } from "../support/inventory";
import { commsDeps, key } from "../support/communications";
import { newResidentAccount, newSite, type Site } from "../support/maintenance";

/**
 * Permissions of communications (communications-05, AC11): the new read permission, who has an
 * Announcements section, every role's own inbox and preferences, a read-only organisation and a
 * support operator under a grant. The doc 03 matrix itself is compared cell by cell in
 * `authorize.test.ts`.
 */
afterAll(() => pool.end());

type Staff = Awaited<ReturnType<typeof newStaff>>;
type Ctx = Parameters<typeof listAnnouncements>[0];

let site: Site;
let announcementId: string;
const staff = {} as Record<"admin" | "warden" | "accountant" | "maintenance", Staff>;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;

beforeAll(async () => {
  site = await newSite("cperm");
  staff.warden = await newStaff(site.org, "warden", "all");
  staff.admin = await newStaff(site.org, "admin", "all");
  staff.accountant = await newStaff(site.org, "accountant", "all");
  staff.maintenance = await newStaff(site.org, "maintenance", "all");
  resident = await newResidentAccount(site.org, site.p1, "Perm Resident");
  announcementId = (
    await publishAnnouncement(
      site.org.ownerCtx,
      {
        propertyIds: [site.p1],
        roles: ["warden", "resident"],
        title: "Permissions notice",
        body: "For the sweep",
        urgent: false,
        idempotencyKey: key(),
      },
      commsDeps,
    )
  ).announcementId;
});

/** The four announcement actions, as the caller would make them. */
const actions = (ctx: Ctx) => ({
  publishAnnouncement: () =>
    publishAnnouncement(
      ctx,
      {
        propertyIds: [site.p1],
        roles: ["warden"],
        title: "T",
        body: "B",
        urgent: false,
        idempotencyKey: randomUUID(),
      },
      commsDeps,
    ),
  previewAudience: () =>
    previewAudience(ctx, { propertyIds: [site.p1], roles: ["warden"] }, commsDeps),
  sendAnnouncementEmails: () => sendAnnouncementEmails(ctx, { announcementId }, commsDeps),
  retryFailedEmails: () => retryFailedEmails(ctx, { announcementId }, commsDeps),
});

/** The announcement reads (list, detail, delivery log). */
const reads = (ctx: Ctx) => ({
  list: () => listAnnouncements(ctx, {}, commsDeps),
  detail: () => getAnnouncement(ctx, { announcementId }, commsDeps),
  summary: () => deliverySummary(ctx, { announcementId }, commsDeps),
  failures: () => listFailures(ctx, { announcementId }, commsDeps),
});

describe("announcement.view (AC11)", () => {
  // AC11
  it("is a read permission, not visible to support, granted to owner, admin and warden only", () => {
    expect(PERMISSION_KIND["announcement.view"]).toBe("read");
    expect(isWrite("announcement.view")).toBe(false);
    expect(isWrite("announcement.publish")).toBe(true);
    expect(SUPPORT_VIEW_PERMISSIONS).not.toContain("announcement.view");
    for (const role of ORG_ROLES) {
      const allowed = ["owner", "admin", "warden"].includes(role);
      expect([role, roleAllows(role, "announcement.view")]).toEqual([role, allowed]);
      expect([role, roleAllows(role, "announcement.publish")]).toEqual([role, allowed]);
    }
  });

  // AC11
  it("shows the Announcements section only to those roles, and Inbox to every staff role and the portal", () => {
    for (const role of ORG_ROLES.filter((r) => r !== "resident")) {
      const labels = managementNav("cperm", (permission) => roleAllows(role, permission)).map(
        (item) => item.label,
      );
      expect([role, labels.includes("Announcements")]).toEqual([
        role,
        ["owner", "admin", "warden"].includes(role),
      ]);
      expect([role, labels.includes("Inbox")]).toEqual([role, true]);
    }
    expect(PORTAL_NAV.map((item) => item.label)).toContain("Inbox");
  });
});

describe("accountant, maintenance and resident (AC11)", () => {
  // AC11
  it("receive announcements by role but have no Announcements pages: every read and action is FORBIDDEN", async () => {
    for (const [who, ctx] of [
      ["accountant", staff.accountant.ctx],
      ["maintenance", staff.maintenance.ctx],
      ["resident", resident.ctx],
    ] as const) {
      for (const [name, call] of Object.entries({ ...reads(ctx), ...actions(ctx) })) {
        expect([who, name, await codeOf(call())]).toEqual([who, name, "FORBIDDEN"]);
      }
    }
  });
});

describe("every role's own inbox and preferences (AC11)", () => {
  // AC11
  it("works for owner, admin, warden, accountant, maintenance and resident", async () => {
    const contexts: [string, Ctx][] = [
      ["owner", site.org.ownerCtx],
      ["admin", staff.admin.ctx],
      ["warden", staff.warden.ctx],
      ["accountant", staff.accountant.ctx],
      ["maintenance", staff.maintenance.ctx],
      ["resident", resident.ctx],
    ];
    for (const [role, ctx] of contexts) {
      expect([role, await codeOf(listInbox(ctx, {}, commsDeps))]).toEqual([role, "ok"]);
      expect([role, await codeOf(unreadCount(ctx, commsDeps))]).toEqual([role, "ok"]);
      expect([role, await codeOf(markNotificationsRead(ctx, { all: true }, commsDeps))]).toEqual([
        role,
        "ok",
      ]);
      expect([role, await codeOf(listPreferences(ctx, commsDeps))]).toEqual([role, "ok"]);
      expect([
        role,
        await codeOf(
          setNotificationPreference(
            ctx,
            { kind: "announcement", channel: "email", enabled: false },
            commsDeps,
          ),
        ),
      ]).toEqual([role, "ok"]);
    }
  });
});

describe("a read-only organisation (AC11)", () => {
  // AC11
  it("lets the list, detail and delivery log work, and refuses publish, send and retry (ORG_READ_ONLY)", async () => {
    const ctx: Ctx = { ...staff.warden.ctx, subscriptionStatus: "read_only" };
    for (const [name, call] of Object.entries(reads(ctx))) {
      expect([name, await codeOf(call())]).toEqual([name, "ok"]);
    }
    for (const [name, call] of Object.entries(actions(ctx))) {
      expect([name, await codeOf(call())]).toEqual([name, "ORG_READ_ONLY"]);
    }
  });

  // AC11
  it("still lets inbox and preferences work, for staff and for the resident", async () => {
    for (const base of [staff.warden.ctx, resident.ctx]) {
      const ctx: Ctx = { ...base, subscriptionStatus: "closed" };
      expect(await codeOf(listInbox(ctx, {}, commsDeps))).toBe("ok");
      expect(await codeOf(unreadCount(ctx, commsDeps))).toBe("ok");
      expect(await codeOf(markNotificationsRead(ctx, { all: true }, commsDeps))).toBe("ok");
      expect(
        await codeOf(
          setNotificationPreference(
            ctx,
            { kind: "announcement", channel: "email", enabled: true },
            commsDeps,
          ),
        ),
      ).toBe("ok");
    }
  });
});

describe("a support operator under a grant (AC11)", () => {
  // AC11
  it("can't read announcements or write, and has no inbox", async () => {
    const operator: Ctx = {
      ...staff.warden.ctx,
      support: { until: new Date(Date.now() + 3_600_000), grantId: randomUUID() },
    } as Ctx;
    for (const [name, call] of Object.entries({ ...reads(operator), ...actions(operator) })) {
      expect([name, await codeOf(call())]).toEqual([name, "FORBIDDEN"]);
    }
    expect(await codeOf(listInbox(operator, {}, commsDeps))).toBe("FORBIDDEN");
    expect(await codeOf(markNotificationsRead(operator, { all: true }, commsDeps))).toBe(
      "FORBIDDEN",
    );
    expect(await unreadCount(operator, commsDeps)).toBe(0);
  });
});
