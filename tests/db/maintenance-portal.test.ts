import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { residents } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty } from "@/server/inventory/properties";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  assignTicket,
  closeTicket,
  confirmResolution,
  reopenTicket,
  setTicketPriority,
  updateTicketStatus,
} from "@/server/maintenance/workflow";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import {
  auditCount,
  eventTypes,
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * The resident's side of maintenance against the real database (maintenance-03): AC9 (raise a
 * complaint from the portal, no property, own list and detail, never another resident's,
 * resident actions) and the read-only organisation (AC13: a resident can't raise a complaint).
 */
afterAll(() => pool.end());

const clock = fakeClock("2026-12-07T10:00:00Z");
const deps = { ...maintenanceDeps, clock };

let site: Site;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;
let neighbour: Awaited<ReturnType<typeof newResidentAccount>>;
let warden: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;

beforeAll(async () => {
  site = await newSite("portal");
  resident = await newResidentAccount(site.org, site.p1, "Asha Resident");
  neighbour = await newResidentAccount(site.org, site.p1, "Next Door");
  warden = await newStaff(site.org, "warden", [site.p1]);
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
});

const complain = (ctx = resident.ctx, extra: Record<string, unknown> = {}) =>
  raise(
    ctx,
    { propertyId: "", category: "electrical", title: "Fan is noisy", ...extra } as never,
    deps,
  );

describe("a resident raises a complaint (AC9)", () => {
  // AC9
  it("is linked to them in their preferred property, open, with a created event", async () => {
    const { ticketId, created } = await complain(resident.ctx, {
      locationNote: "By the window",
    });
    expect(created).toBe(true);
    const view = await getTicket(resident.ctx, { ticketId }, deps);
    expect(view).toMatchObject({
      status: "open",
      propertyId: site.p1,
      residentName: "Asha Resident",
      locationNote: "By the window",
      raisedByRole: "resident",
      roomId: null,
      bedId: null,
    });
    expect(view.events.map((event) => event.type)).toEqual(["created"]);
    expect(await auditCount(site.org.orgId, "ticket.created", ticketId)).toBe(1);
  });

  // AC9
  it("ignores a property, room or bed the resident sends: the property is their profile's", async () => {
    const { ticketId } = await complain(resident.ctx, {
      propertyId: site.p2,
      roomId: site.room2,
      bedId: site.bed3,
    });
    expect(await getTicket(resident.ctx, { ticketId }, deps)).toMatchObject({
      propertyId: site.p1,
      roomId: null,
      bedId: null,
    });
  });

  // AC9
  it("returns the first complaint for a retried idempotency key", async () => {
    const key = randomUUID();
    const first = await complain(resident.ctx, { idempotencyKey: key });
    const second = await complain(resident.ctx, { idempotencyKey: key });
    expect(second).toEqual({ ticketId: first.ticketId, created: false });
    expect(await eventTypes(site.org.orgId, first.ticketId)).toEqual(["created"]);
    expect(await auditCount(site.org.orgId, "ticket.created", first.ticketId)).toBe(1);
  });

  // AC9
  it("answers RESIDENT_NO_PROPERTY without a preferred property, NOT_FOUND without a record", async () => {
    const homeless = await newResidentAccount(site.org, null, "No Property");
    expect(await codeOf(complain(homeless.ctx))).toBe("RESIDENT_NO_PROPERTY");
    // A resident membership with no resident record.
    const bare = await newResidentAccount(site.org, site.p1, "Bare");
    await withTenant(
      site.org,
      (tx) => tx.update(residents).set({ userId: null }).where(eq(residents.id, bare.residentId)),
      database,
    );
    expect(await codeOf(complain(bare.ctx))).toBe("NOT_FOUND");
  });

  // AC9
  it("refuses a complaint when the preferred property is archived", async () => {
    const other = await newSite("portalarch");
    const r = await newResidentAccount(other.org, other.p2, "Archived Home");
    await archiveProperty(
      other.org.ownerCtx,
      { propertyId: other.p2, reason: "closed" },
      inventoryDeps,
    );
    expect(await codeOf(complain(r.ctx))).toBe("INVALID_TRANSITION");
  });

  // AC13
  it("is refused with ORG_READ_ONLY in a read-only organisation, while reading still works", async () => {
    const lapsed = await newSite("portalro");
    const r = await newResidentAccount(lapsed.org, lapsed.p1, "Lapsed Resident");
    const { ticketId } = await complain(r.ctx);
    await setSubscription(lapsed.org, { status: "read_only" });
    const roCtx = (await newResidentAccount(lapsed.org, lapsed.p1, "Lapsed Two")).ctx;
    expect(roCtx.subscriptionStatus).toBe("read_only");
    expect(await codeOf(complain(roCtx))).toBe("ORG_READ_ONLY");
    const lapsedCtx = { ...r.ctx, subscriptionStatus: "read_only" as const };
    expect(await codeOf(complain(lapsedCtx))).toBe("ORG_READ_ONLY");
    expect((await listTickets(lapsedCtx, {}, deps)).tickets.map((t) => t.id)).toContain(ticketId);
    expect((await getTicket(lapsedCtx, { ticketId }, deps)).status).toBe("open");
  });
});

describe("a resident follows their complaint (AC9)", () => {
  // AC9
  it("sees status, assignee name and team, the resolution note, resolved_at and the whole timeline", async () => {
    const { ticketId } = await complain(resident.ctx);
    await assignTicket(
      warden.ctx,
      { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
      deps,
    );
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "start" },
      deps,
    );
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "in_progress", action: "resolve", note: "Replaced the bearing" },
      deps,
    );
    const view = await getTicket(resident.ctx, { ticketId }, deps);
    expect(view).toMatchObject({
      status: "resolved",
      assigneeName: plumber.userId,
      team: "maintenance",
      resolutionNote: "Replaced the bearing",
      resolvedAt: clock.now(),
    });
    expect(view.events.map((event) => event.type)).toEqual([
      "created",
      "assigned",
      "started",
      "resolved",
    ]);
    expect(view.actions).toMatchObject({
      confirm: true,
      reopen: true,
      start: false,
      assign: false,
    });

    // The resident confirms, then reopens within the window.
    await confirmResolution(resident.ctx, { ticketId, fromStatus: "resolved" }, deps);
    await reopenTicket(
      resident.ctx,
      { ticketId, fromStatus: "closed", reason: "Noisy again" },
      deps,
    );
    expect((await getTicket(resident.ctx, { ticketId }, deps)).status).toBe("reopened");
  });

  // AC9
  it("lists only their own complaints, and another resident's is NOT_FOUND", async () => {
    const mine = (await complain(resident.ctx)).ticketId;
    const theirs = (await complain(neighbour.ctx)).ticketId;
    const listed = (await listTickets(resident.ctx, { status: "all" }, deps)).tickets.map(
      (t) => t.id,
    );
    expect(listed).toContain(mine);
    expect(listed).not.toContain(theirs);
    expect(await codeOf(getTicket(resident.ctx, { ticketId: theirs }, deps))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        confirmResolution(resident.ctx, { ticketId: theirs, fromStatus: "resolved" }, deps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        reopenTicket(resident.ctx, { ticketId: theirs, fromStatus: "closed", reason: "No" }, deps),
      ),
    ).toBe("NOT_FOUND");
  });

  // AC9
  it("keeps showing earlier complaints after the preferred property changes (ownership decides)", async () => {
    const mover = await newResidentAccount(site.org, site.p1, "Mover");
    const { ticketId } = await complain(mover.ctx);
    await withTenant(
      site.org,
      (tx) =>
        tx
          .update(residents)
          .set({ preferredPropertyId: site.p2 })
          .where(eq(residents.id, mover.residentId)),
      database,
    );
    expect((await getTicket(mover.ctx, { ticketId }, deps)).propertyId).toBe(site.p1);
    expect((await listTickets(mover.ctx, {}, deps)).tickets.map((t) => t.id)).toContain(ticketId);
  });

  // AC9
  it("refuses a resident for assign, start, resolve, priority and close (FORBIDDEN)", async () => {
    const { ticketId } = await complain(resident.ctx);
    expect(
      await codeOf(
        assignTicket(
          resident.ctx,
          { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        updateTicketStatus(resident.ctx, { ticketId, fromStatus: "open", action: "start" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        updateTicketStatus(
          resident.ctx,
          { ticketId, fromStatus: "open", action: "resolve", note: "I fixed it" },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(setTicketPriority(resident.ctx, { ticketId, priority: "high" }, deps)),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        closeTicket(resident.ctx, { ticketId, fromStatus: "open", reason: "withdrawn" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect((await getTicket(resident.ctx, { ticketId }, deps)).status).toBe("open");
  });

  // AC9
  it("lets a resident see a ticket staff raised about them, but not one that names someone else", async () => {
    const { ticketId } = await raise(
      warden.ctx,
      { propertyId: site.p1, residentId: resident.residentId, title: "Staff raised" },
      deps,
    );
    expect((await getTicket(resident.ctx, { ticketId }, deps)).title).toBe("Staff raised");
    expect(await codeOf(getTicket(neighbour.ctx, { ticketId }, deps))).toBe("NOT_FOUND");
  });
});
