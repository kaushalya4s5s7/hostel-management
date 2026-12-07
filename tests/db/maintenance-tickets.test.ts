import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickets } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty } from "@/server/inventory/properties";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  fieldErrorsOf,
  newStaff,
  pool,
} from "../support/inventory";
import {
  auditCount,
  eventTypes,
  maintenanceDeps,
  newResident,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * Raising a ticket and working the queue against the real database as app_rw
 * (maintenance-01): AC1 (raise, validation, scope, archived property, idempotency) and AC3
 * (order, filters, paging, scope, bad filters).
 */
afterAll(() => pool.end());

describe("createTicket (AC1)", () => {
  let site: Site;
  let warden: Awaited<ReturnType<typeof newStaff>>;
  beforeAll(async () => {
    site = await newSite("tk1");
    warden = await newStaff(site.org, "warden", [site.p1]);
  });

  // AC1
  it("raises an open ticket with a created event and one audit row", async () => {
    const { ticketId, created } = await raise(warden.ctx, {
      propertyId: site.p1,
      roomId: site.room1,
      bedId: site.bed1,
      locationNote: "2nd floor bathroom",
    });
    expect(created).toBe(true);
    const detail = await getTicket(warden.ctx, { ticketId }, maintenanceDeps);
    expect(detail).toMatchObject({
      status: "open",
      category: "plumbing",
      priority: "normal",
      roomNumber: "101",
      locationNote: "2nd floor bathroom",
      assigneeName: null,
      team: null,
    });
    expect(detail.events.map((event) => event.type)).toEqual(["created"]);
    expect(detail.events[0]).toMatchObject({ toStatus: "open", actorRole: "warden" });
    expect(await auditCount(site.org.orgId, "ticket.created", ticketId)).toBe(1);
  });

  // AC1
  it("refuses unknown words, an empty title, a foreign room and a bed of another room", async () => {
    expect(
      await fieldErrorsOf(raise(warden.ctx, { propertyId: site.p1, category: "magic" as never })),
    ).toEqual(["category"]);
    expect(
      await fieldErrorsOf(raise(warden.ctx, { propertyId: site.p1, priority: "now" as never })),
    ).toEqual(["priority"]);
    expect(await fieldErrorsOf(raise(warden.ctx, { propertyId: site.p1, title: "  " }))).toEqual([
      "title",
    ]);
    expect(await codeOf(raise(warden.ctx, { propertyId: site.p1, roomId: site.room2 }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      await fieldErrorsOf(raise(warden.ctx, { propertyId: site.p1, roomId: site.room2 })),
    ).toEqual(["roomId"]);
    // A bed of room 2 with room 1 chosen.
    expect(
      await fieldErrorsOf(
        raise(warden.ctx, { propertyId: site.p1, roomId: site.room1, bedId: site.bed3 }),
      ),
    ).toEqual(["bedId"]);
    expect(
      await fieldErrorsOf(raise(warden.ctx, { propertyId: site.p1, bedId: site.bed1 })),
    ).toEqual(["roomId"]);
  });

  // AC1
  it("answers NOT_FOUND for a property outside the scope, INVALID_TRANSITION for an archived one", async () => {
    expect(await codeOf(raise(warden.ctx, { propertyId: site.p2 }))).toBe("NOT_FOUND");
    expect(await codeOf(raise(warden.ctx, { propertyId: randomUUID() }))).toBe("NOT_FOUND");
    const spare = await newSite("tk1b");
    const w = await newStaff(spare.org, "warden", "all");
    await archiveProperty(
      spare.org.ownerCtx,
      { propertyId: spare.p2, reason: "closed for the test" },
      inventoryDeps,
    );
    expect(await codeOf(raise(w.ctx, { propertyId: spare.p2 }))).toBe("INVALID_TRANSITION");
  });

  // AC1
  it("links a resident the caller can see, and hides one outside their scope", async () => {
    const resident = await newResident(site.org, "9300000001", site.p1);
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1, residentId: resident });
    expect((await getTicket(warden.ctx, { ticketId }, maintenanceDeps)).residentName).toContain(
      "Resident",
    );
    const other = await newResident(site.org, "9300000002", site.p2);
    expect(await codeOf(raise(warden.ctx, { propertyId: site.p1, residentId: other }))).toBe(
      "NOT_FOUND",
    );
  });

  // AC1
  it("returns the first ticket for the same idempotency key: one ticket, one event, one audit row", async () => {
    const key = randomUUID();
    const first = await raise(warden.ctx, { propertyId: site.p1, idempotencyKey: key });
    const second = await raise(warden.ctx, { propertyId: site.p1, idempotencyKey: key });
    expect(second).toEqual({ ticketId: first.ticketId, created: false });
    const count = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from tickets where idempotency_key = ${key}`,
        ),
      database,
    );
    expect(count.rows[0]!.n).toBe(1);
    expect(await eventTypes(site.org.orgId, first.ticketId)).toEqual(["created"]);
    expect(await auditCount(site.org.orgId, "ticket.created", first.ticketId)).toBe(1);
  });

  // AC1
  it("lets two concurrent requests with one key create one ticket", async () => {
    const key = randomUUID();
    const results = await Promise.all([
      raise(warden.ctx, { propertyId: site.p1, idempotencyKey: key }),
      raise(warden.ctx, { propertyId: site.p1, idempotencyKey: key }),
    ]);
    expect(results[0]!.ticketId).toBe(results[1]!.ticketId);
    expect(results.filter((result) => result.created)).toHaveLength(1);
  });

  // AC1
  it("is refused for an accountant (FORBIDDEN)", async () => {
    const accountant = await newStaff(site.org, "accountant", "all");
    expect(await codeOf(raise(accountant.ctx, { propertyId: site.p1 }))).toBe("FORBIDDEN");
  });
});

describe("listTickets (AC3)", () => {
  let site: Site;
  let warden: Awaited<ReturnType<typeof newStaff>>;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    site = await newSite("tk3");
    warden = await newStaff(site.org, "warden", [site.p1]);
    const owner = site.org.ownerCtx;
    const make = async (name: string, priority: string, category = "plumbing", p = site.p1) => {
      ids[name] = (
        await raise(owner, {
          propertyId: p,
          title: name,
          priority: priority as never,
          category: category as never,
        })
      ).ticketId;
      // Distinct, ordered creation times without sleeping.
      await withTenant(
        site.org,
        (tx) =>
          tx
            .update(tickets)
            .set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, Object.keys(ids).length)) })
            .where(eq(tickets.id, ids[name]!)),
        database,
      );
    };
    await make("old-low", "low");
    await make("old-normal", "normal", "electrical");
    await make("mid-emergency", "emergency");
    await make("new-high", "high", "internet");
    await make("new-emergency", "emergency");
    await make("p2-ticket", "emergency", "plumbing", site.p2);
  });

  // AC3
  it("orders emergency, high, normal, low, then oldest first", async () => {
    const page = await listTickets(site.org.ownerCtx, { propertyId: site.p1 }, maintenanceDeps);
    expect(page.tickets.map((t) => t.title)).toEqual([
      "mid-emergency",
      "new-emergency",
      "new-high",
      "old-normal",
      "old-low",
    ]);
  });

  // AC3
  it("never lists a ticket of a property outside the scope, and its detail is NOT_FOUND", async () => {
    const page = await listTickets(warden.ctx, {}, maintenanceDeps);
    expect(page.tickets.map((t) => t.title)).not.toContain("p2-ticket");
    expect(page.total).toBe(5);
    expect(
      await codeOf(getTicket(warden.ctx, { ticketId: ids["p2-ticket"]! }, maintenanceDeps)),
    ).toBe("NOT_FOUND");
    expect(await codeOf(getTicket(warden.ctx, { ticketId: randomUUID() }, maintenanceDeps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getTicket(warden.ctx, { ticketId: "nope" }, maintenanceDeps))).toBe(
      "NOT_FOUND",
    );
  });

  // AC3
  it("narrows by priority, category, property and assignee", async () => {
    const titles = async (filter: Parameters<typeof listTickets>[1]) =>
      (await listTickets(site.org.ownerCtx, filter, maintenanceDeps)).tickets.map((t) => t.title);
    expect(await titles({ priority: "emergency" })).toHaveLength(3);
    expect(await titles({ priority: "low" })).toEqual(["old-low"]);
    expect(await titles({ category: "electrical" })).toEqual(["old-normal"]);
    expect(await titles({ propertyId: site.p2 })).toEqual(["p2-ticket"]);
    expect(await titles({ assignee: "unassigned" })).toHaveLength(6);
    expect(await titles({ assignee: randomUUID() })).toEqual([]);
  });

  // AC3
  it("hides closed tickets by default and shows them by status", async () => {
    await withTenant(
      site.org,
      (tx) =>
        tx
          .update(tickets)
          .set({ status: "closed", closedAt: new Date() })
          .where(eq(tickets.id, ids["old-low"]!)),
      database,
    );
    const open = await listTickets(site.org.ownerCtx, { propertyId: site.p1 }, maintenanceDeps);
    expect(open.tickets.map((t) => t.title)).not.toContain("old-low");
    const closed = await listTickets(
      site.org.ownerCtx,
      { status: "closed", propertyId: site.p1 },
      maintenanceDeps,
    );
    expect(closed.tickets.map((t) => t.title)).toEqual(["old-low"]);
    const all = await listTickets(
      site.org.ownerCtx,
      { status: "all", propertyId: site.p1 },
      maintenanceDeps,
    );
    expect(all.total).toBe(5);
  });

  // AC3
  it("pages 20 to a page", async () => {
    const big = await newSite("tk3big");
    for (let i = 0; i < 23; i++) {
      await raise(big.org.ownerCtx, { propertyId: big.p1, title: `T${i}` });
    }
    const first = await listTickets(big.org.ownerCtx, {}, maintenanceDeps);
    expect([first.tickets.length, first.total, first.pageSize]).toEqual([20, 23, 20]);
    const second = await listTickets(big.org.ownerCtx, { page: 2 }, maintenanceDeps);
    expect(second.tickets).toHaveLength(3);
    expect(new Set([...first.tickets, ...second.tickets].map((t) => t.id)).size).toBe(23);
  });

  // AC3
  it("refuses a bad filter value with VALIDATION_FAILED", async () => {
    for (const filter of [
      { status: "stuck" },
      { priority: "urgent" },
      { category: "magic" },
      { propertyId: "not-a-uuid" },
      { assignee: "somebody" },
      { page: 0 },
    ]) {
      expect(
        (await fieldErrorsOf(listTickets(site.org.ownerCtx, filter as never, maintenanceDeps)))
          .length,
      ).toBeGreaterThan(0);
    }
  });

  // AC3
  it("does not list another organisation's tickets", async () => {
    const other = await newSite("tk3other");
    await raise(other.org.ownerCtx, { propertyId: other.p1, title: "foreign" });
    const page = await listTickets(site.org.ownerCtx, { status: "all" }, maintenanceDeps);
    expect(page.tickets.map((t) => t.title)).not.toContain("foreign");
  });
});
