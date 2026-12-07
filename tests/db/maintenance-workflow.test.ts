import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import type { TicketStatus } from "@/lib/maintenance";
import { memberships } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { listAssignees } from "@/server/maintenance/assignees";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  assignTicket,
  closeTicket,
  confirmResolution,
  reopenTicket,
  setTicketPriority,
  updateTicketStatus,
} from "@/server/maintenance/workflow";
import { adminDatabaseUrl } from "../support/database";
import { codeOf, database, fieldErrorsOf, newStaff, pool } from "../support/inventory";
import {
  auditCount,
  eventTypes,
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  setTicket,
  type Site,
} from "../support/maintenance";

/**
 * Assignment, the status timeline, close and reopen against the real database as app_rw
 * (maintenance-02): AC2 (maintenance raises), AC4 (assign, team, eligibility, priority), AC5
 * (the whole transition table, stale and repeated requests, concurrent resolves), AC6
 * (close, reopen window), AC7 (immutable history) and AC8 (what maintenance sees: tickets).
 */
afterAll(() => pool.end());

const clock = fakeClock("2026-12-07T10:00:00Z");
const deps = { ...maintenanceDeps, clock };

let site: Site;
let warden: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;
let elsewhere: Awaited<ReturnType<typeof newStaff>>;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;

beforeAll(async () => {
  site = await newSite("wf");
  warden = await newStaff(site.org, "warden", [site.p1]);
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
  elsewhere = await newStaff(site.org, "maintenance", [site.p2]);
  resident = await newResidentAccount(site.org, site.p1);
});

/** A fresh ticket in P1 raised by the owner, optionally linked to the resident. */
async function fresh(link = false, priority: "normal" | "emergency" = "normal") {
  const { ticketId } = await raise(
    site.org.ownerCtx,
    { propertyId: site.p1, priority, ...(link ? { residentId: resident.residentId } : {}) },
    deps,
  );
  return ticketId;
}

const detail = (ctx: Parameters<typeof getTicket>[0], ticketId: string) =>
  getTicket(ctx, { ticketId }, deps);

async function assign(ticketId: string, to = plumber.membershipId, from: TicketStatus = "open") {
  return assignTicket(warden.ctx, { ticketId, assigneeMembershipId: to, fromStatus: from }, deps);
}

describe("maintenance raises a ticket (AC2)", () => {
  // AC2
  it("assigns it to themselves with team Maintenance, and it is in their list", async () => {
    const { ticketId } = await raise(plumber.ctx, { propertyId: site.p1 }, deps);
    const view = await detail(plumber.ctx, ticketId);
    expect(view).toMatchObject({
      status: "assigned",
      team: "maintenance",
      assigneeMembershipId: plumber.membershipId,
      assigneeName: plumber.userId,
    });
    expect(view.events.map((event) => event.type)).toEqual(["created", "assigned"]);
    const mine = await listTickets(plumber.ctx, {}, deps);
    expect(mine.tickets.map((t) => t.id)).toContain(ticketId);
    expect(await auditCount(site.org.orgId, "ticket.created", ticketId)).toBe(1);
  });

  // AC2
  it("is refused outside their scope (NOT_FOUND) and with a resident (FORBIDDEN)", async () => {
    expect(await codeOf(raise(plumber.ctx, { propertyId: site.p2 }, deps))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        raise(plumber.ctx, { propertyId: site.p1, residentId: resident.residentId }, deps),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("assignment and priority (AC4)", () => {
  // AC4
  it("assigns an open ticket: assigned event, name and team on the detail; reassigning adds one", async () => {
    const ticketId = await fresh();
    expect(await assign(ticketId)).toMatchObject({ status: "assigned", changed: true });
    let view = await detail(warden.ctx, ticketId);
    expect(view).toMatchObject({ assigneeName: plumber.userId, team: "maintenance" });
    expect(await auditCount(site.org.orgId, "ticket.assigned", ticketId)).toBe(1);

    // Reassign to the warden herself: team Warden, a second event.
    expect(await assign(ticketId, warden.membershipId, "assigned")).toMatchObject({
      status: "assigned",
      changed: true,
    });
    view = await detail(warden.ctx, ticketId);
    expect(view).toMatchObject({ assigneeName: warden.userId, team: "warden" });
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(["created", "assigned", "assigned"]);
    expect(await auditCount(site.org.orgId, "ticket.assigned", ticketId)).toBe(2);
  });

  // AC4
  it("assigning the current assignee again changes nothing", async () => {
    const ticketId = await fresh();
    await assign(ticketId);
    const again = await assign(ticketId, plumber.membershipId, "assigned");
    expect(again.changed).toBe(false);
    expect(await eventTypes(site.org.orgId, ticketId)).toHaveLength(2);
  });

  // AC4
  it("refuses an accountant, a resident, a revoked and an out-of-scope member", async () => {
    const ticketId = await fresh();
    const accountant = await newStaff(site.org, "accountant", "all");
    const revoked = await newStaff(site.org, "maintenance", [site.p1]);
    await withTenant(
      site.org,
      (tx) =>
        tx
          .update(memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(sql`${memberships.id} = ${revoked.membershipId}`),
      database,
    );
    for (const who of [
      accountant.membershipId,
      resident.membershipId,
      revoked.membershipId,
      elsewhere.membershipId,
    ]) {
      expect(await codeOf(assign(ticketId, who))).toBe("ASSIGNEE_NOT_ELIGIBLE");
    }
    expect((await detail(warden.ctx, ticketId)).status).toBe("open");
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(["created"]);
  });

  // AC4
  it("answers NOT_FOUND for another organisation's membership id", async () => {
    const other = await newSite("wfother");
    const foreign = await newStaff(other.org, "maintenance", "all");
    expect(await codeOf(assign(await fresh(), foreign.membershipId))).toBe("NOT_FOUND");
  });

  // AC4
  it("lists the eligible assignees of a property for the form", async () => {
    const names = (await listAssignees(warden.ctx, { propertyId: site.p1 }, deps)).map(
      (member) => member.membershipId,
    );
    expect(names).toContain(plumber.membershipId);
    expect(names).toContain(warden.membershipId);
    expect(names).not.toContain(elsewhere.membershipId);
  });

  // AC4
  it("flags an assignee who was revoked later, and keeps them on the ticket", async () => {
    const ticketId = await fresh();
    const temp = await newStaff(site.org, "maintenance", [site.p1]);
    await assign(ticketId, temp.membershipId);
    await withTenant(
      site.org,
      (tx) =>
        tx
          .update(memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(sql`${memberships.id} = ${temp.membershipId}`),
      database,
    );
    const view = await detail(warden.ctx, ticketId);
    expect(view).toMatchObject({ assigneeMembershipId: temp.membershipId, assigneeInactive: true });
    const row = (await listTickets(warden.ctx, {}, deps)).tickets.find((t) => t.id === ticketId);
    expect(row?.assigneeInactive).toBe(true);
  });

  // AC4
  it("sets the priority with an event (not on a closed ticket); the same priority is a no-op", async () => {
    const ticketId = await fresh();
    expect(await setTicketPriority(warden.ctx, { ticketId, priority: "high" }, deps)).toMatchObject(
      { changed: true },
    );
    expect((await detail(warden.ctx, ticketId)).priority).toBe("high");
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(["created", "priority_changed"]);
    expect(await auditCount(site.org.orgId, "ticket.priority_changed", ticketId)).toBe(1);
    expect(
      (await setTicketPriority(warden.ctx, { ticketId, priority: "high" }, deps)).changed,
    ).toBe(false);
    expect(await auditCount(site.org.orgId, "ticket.priority_changed", ticketId)).toBe(1);
    await closeTicket(warden.ctx, { ticketId, fromStatus: "open", reason: "withdrawn" }, deps);
    expect(await codeOf(setTicketPriority(warden.ctx, { ticketId, priority: "low" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC4
  it("refuses maintenance and residents for assign and priority (FORBIDDEN)", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    for (const ctx of [plumber.ctx, resident.ctx]) {
      expect(
        await codeOf(
          assignTicket(
            ctx,
            { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "assigned" },
            deps,
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(await codeOf(setTicketPriority(ctx, { ticketId, priority: "high" }, deps))).toBe(
        "FORBIDDEN",
      );
    }
  });
});

describe("the transition table (AC5)", () => {
  const STATUSES: TicketStatus[] = [
    "open",
    "assigned",
    "in_progress",
    "resolved",
    "closed",
    "reopened",
  ];
  type Probe = {
    name: string;
    allowedFrom: TicketStatus[];
    run: (ticketId: string, from: TicketStatus) => Promise<unknown>;
    to: TicketStatus;
  };
  const probes: Probe[] = [
    {
      name: "assign",
      allowedFrom: ["open", "reopened", "assigned", "in_progress"],
      to: "assigned",
      run: (ticketId, from) =>
        assignTicket(
          warden.ctx,
          { ticketId, assigneeMembershipId: warden.membershipId, fromStatus: from },
          deps,
        ),
    },
    {
      name: "start",
      allowedFrom: ["assigned", "reopened"],
      to: "in_progress",
      run: (ticketId, from) =>
        updateTicketStatus(warden.ctx, { ticketId, fromStatus: from, action: "start" }, deps),
    },
    {
      name: "resolve",
      allowedFrom: ["assigned", "in_progress", "reopened"],
      to: "resolved",
      run: (ticketId, from) =>
        updateTicketStatus(
          warden.ctx,
          { ticketId, fromStatus: from, action: "resolve", note: "Fixed the washer" },
          deps,
        ),
    },
    {
      name: "close",
      allowedFrom: ["open", "assigned", "in_progress", "reopened", "resolved"],
      to: "closed",
      run: (ticketId, from) =>
        closeTicket(warden.ctx, { ticketId, fromStatus: from, reason: "duplicate" }, deps),
    },
    {
      name: "confirm",
      allowedFrom: ["resolved"],
      to: "closed",
      run: (ticketId, from) =>
        confirmResolution(resident.ctx, { ticketId, fromStatus: from }, deps),
    },
    {
      name: "reopen",
      allowedFrom: ["resolved", "closed"],
      to: "reopened",
      run: (ticketId, from) =>
        reopenTicket(warden.ctx, { ticketId, fromStatus: from, reason: "Leaking again" }, deps),
    },
  ];

  /** A ticket forced into `status` (setup: no action reaches every state directly). */
  async function ticketIn(status: TicketStatus) {
    const ticketId = await fresh(true);
    const now = clock.now();
    await setTicket(site.org.orgId, ticketId, {
      status,
      ...(status === "open"
        ? {}
        : { assigneeMembershipId: plumber.membershipId, team: "maintenance" as const }),
      ...(status === "resolved" || status === "closed" ? { resolvedAt: now } : {}),
      ...(status === "closed" ? { closedAt: now } : {}),
    });
    return ticketId;
  }

  // AC5
  for (const probe of probes) {
    it(`${probe.name}: allowed from ${probe.allowedFrom.join(", ")}, every other status is INVALID_TRANSITION`, async () => {
      for (const status of STATUSES) {
        const ticketId = await ticketIn(status);
        const events = await eventTypes(site.org.orgId, ticketId);
        if (probe.allowedFrom.includes(status)) {
          await probe.run(ticketId, status);
          const view = await detail(warden.ctx, ticketId);
          expect(view.status, `${probe.name} from ${status}`).toBe(probe.to);
          expect((await eventTypes(site.org.orgId, ticketId)).length).toBe(events.length + 1);
        } else {
          expect(await codeOf(probe.run(ticketId, status)), `${probe.name} from ${status}`).toBe(
            "INVALID_TRANSITION",
          );
          const view = await detail(warden.ctx, ticketId);
          expect(view.status).toBe(status);
          expect(await eventTypes(site.org.orgId, ticketId)).toEqual(events);
        }
      }
    });
  }

  // AC5
  it("writes one audit row per allowed transition", async () => {
    const ticketId = await ticketIn("assigned");
    await updateTicketStatus(
      warden.ctx,
      { ticketId, fromStatus: "assigned", action: "start" },
      deps,
    );
    await updateTicketStatus(
      warden.ctx,
      { ticketId, fromStatus: "in_progress", action: "resolve", note: "Done" },
      deps,
    );
    await confirmResolution(resident.ctx, { ticketId, fromStatus: "resolved" }, deps);
    await reopenTicket(
      resident.ctx,
      { ticketId, fromStatus: "closed", reason: "It broke again" },
      deps,
    );
    expect(await auditCount(site.org.orgId, "ticket.status_changed", ticketId)).toBe(3);
    expect(await auditCount(site.org.orgId, "ticket.reopened", ticketId)).toBe(1);
  });

  // AC5
  it("refuses a start without an assignee and a resolve without a note", async () => {
    const ticketId = await ticketIn("reopened");
    await setTicket(site.org.orgId, ticketId, { assigneeMembershipId: null, team: null });
    expect(
      await codeOf(
        updateTicketStatus(warden.ctx, { ticketId, fromStatus: "reopened", action: "start" }, deps),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(
      await fieldErrorsOf(
        updateTicketStatus(
          warden.ctx,
          { ticketId, fromStatus: "reopened", action: "resolve", note: "  " },
          deps,
        ),
      ),
    ).toEqual(["note"]);
    expect((await detail(warden.ctx, ticketId)).status).toBe("reopened");
  });

  // AC5
  it("refuses a stale fromStatus without changing anything", async () => {
    const ticketId = await ticketIn("assigned");
    await updateTicketStatus(
      warden.ctx,
      { ticketId, fromStatus: "assigned", action: "start" },
      deps,
    );
    const before = await eventTypes(site.org.orgId, ticketId);
    // Another person's screen still shows "assigned".
    const other = await newStaff(site.org, "admin", "all");
    expect(
      await codeOf(
        updateTicketStatus(other.ctx, { ticketId, fromStatus: "assigned", action: "start" }, deps),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(before);
  });

  // AC5
  it("returns the ticket unchanged for a repeat of the request that just succeeded", async () => {
    const ticketId = await ticketIn("assigned");
    const input = { ticketId, fromStatus: "assigned" as const, action: "start" as const };
    const first = await updateTicketStatus(warden.ctx, input, deps);
    const second = await updateTicketStatus(warden.ctx, input, deps);
    expect(first.changed).toBe(true);
    expect(second).toMatchObject({ ticketId, status: "in_progress", changed: false });
    expect(await eventTypes(site.org.orgId, ticketId)).toHaveLength(2);
    expect(await auditCount(site.org.orgId, "ticket.status_changed", ticketId)).toBe(1);
    // The same for an assignment retried after it succeeded.
    const open = await fresh();
    await assign(open);
    expect((await assign(open)).changed).toBe(false);
    expect(await auditCount(site.org.orgId, "ticket.assigned", open)).toBe(1);
  });

  // AC5
  it("two concurrent resolves produce exactly one resolved event", async () => {
    const other = await newStaff(site.org, "admin", "all");
    for (const [a, b] of [
      [warden.ctx, other.ctx],
      [warden.ctx, warden.ctx],
    ] as const) {
      const ticketId = await ticketIn("in_progress");
      const resolve = (ctx: typeof a) =>
        updateTicketStatus(
          ctx,
          { ticketId, fromStatus: "in_progress", action: "resolve", note: "Replaced the part" },
          deps,
        );
      const results = await Promise.allSettled([resolve(a), resolve(b)]);
      expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
      for (const r of results) {
        if (r.status === "rejected") {
          expect((r.reason as { code: string }).code).toBe("INVALID_TRANSITION");
        }
      }
      const types = await eventTypes(site.org.orgId, ticketId);
      expect(types.filter((type) => type === "resolved")).toHaveLength(1);
      expect(await auditCount(site.org.orgId, "ticket.status_changed", ticketId)).toBe(1);
    }
  });
});

describe("close and reopen (AC6)", () => {
  // AC6
  it("a resident confirms their resolved ticket, which closes it with closed_at", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "Done" },
      deps,
    );
    await confirmResolution(resident.ctx, { ticketId, fromStatus: "resolved" }, deps);
    const view = await detail(warden.ctx, ticketId);
    expect(view.status).toBe("closed");
    expect(view.closedAt).toEqual(clock.now());
  });

  // AC6
  it("a triage role closes a resolved ticket, but an open one only with a reason", async () => {
    const resolved = await fresh();
    await assign(resolved);
    await updateTicketStatus(
      warden.ctx,
      { ticketId: resolved, fromStatus: "assigned", action: "resolve", note: "Done" },
      deps,
    );
    expect(
      (await closeTicket(warden.ctx, { ticketId: resolved, fromStatus: "resolved" }, deps)).status,
    ).toBe("closed");

    const open = await fresh();
    expect(
      await fieldErrorsOf(closeTicket(warden.ctx, { ticketId: open, fromStatus: "open" }, deps)),
    ).toEqual(["reason"]);
    expect(
      (
        await closeTicket(
          warden.ctx,
          { ticketId: open, fromStatus: "open", reason: "not_reproducible" },
          deps,
        )
      ).status,
    ).toBe("closed");
  });

  // AC6
  it("reopens a resolved or closed ticket within the window, keeping the assignee, and refuses after it", async () => {
    const local = fakeClock("2026-12-07T10:00:00Z");
    const d = { ...maintenanceDeps, clock: local };
    const ticketId = (
      await raise(site.org.ownerCtx, { propertyId: site.p1, residentId: resident.residentId }, d)
    ).ticketId;
    await assignTicket(
      warden.ctx,
      { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
      d,
    );
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "Fixed" },
      d,
    );
    // Day 6: the resident reopens a resolved ticket.
    local.advance(6 * 86_400_000);
    expect(
      (
        await reopenTicket(
          resident.ctx,
          { ticketId, fromStatus: "resolved", reason: "Still dripping" },
          d,
        )
      ).status,
    ).toBe("reopened");
    const reopened = await getTicket(warden.ctx, { ticketId }, d);
    expect(reopened).toMatchObject({
      status: "reopened",
      assigneeMembershipId: plumber.membershipId,
      team: "maintenance",
    });

    // Resolve and close again; closed_at starts a fresh window.
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "reopened", action: "resolve", note: "Fixed properly" },
      d,
    );
    await closeTicket(warden.ctx, { ticketId, fromStatus: "resolved" }, d);
    local.advance(7 * 86_400_000);
    expect(
      (await reopenTicket(warden.ctx, { ticketId, fromStatus: "closed", reason: "Seen again" }, d))
        .status,
    ).toBe("reopened");

    // After the window: INVALID_TRANSITION, for both statuses.
    const late = (
      await raise(site.org.ownerCtx, { propertyId: site.p1, residentId: resident.residentId }, d)
    ).ticketId;
    await assignTicket(
      warden.ctx,
      { ticketId: late, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
      d,
    );
    await updateTicketStatus(
      plumber.ctx,
      { ticketId: late, fromStatus: "assigned", action: "resolve", note: "Fixed" },
      d,
    );
    local.advance(7 * 86_400_000 + 60_000);
    expect(
      await codeOf(
        reopenTicket(resident.ctx, { ticketId: late, fromStatus: "resolved", reason: "Again" }, d),
      ),
    ).toBe("INVALID_TRANSITION");
    await closeTicket(warden.ctx, { ticketId: late, fromStatus: "resolved" }, d);
    local.advance(7 * 86_400_000 + 60_000);
    expect(
      await codeOf(
        reopenTicket(warden.ctx, { ticketId: late, fromStatus: "closed", reason: "Again" }, d),
      ),
    ).toBe("INVALID_TRANSITION");
  });

  // AC6
  it("refuses a reopen without a reason", async () => {
    const ticketId = await fresh();
    await closeTicket(warden.ctx, { ticketId, fromStatus: "open", reason: "withdrawn" }, deps);
    expect(
      await fieldErrorsOf(
        reopenTicket(warden.ctx, { ticketId, fromStatus: "closed", reason: "" }, deps),
      ),
    ).toEqual(["reason"]);
  });

  // AC6
  it("refuses maintenance for close and reopen (FORBIDDEN) and a resident for close", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    expect(
      await codeOf(
        closeTicket(plumber.ctx, { ticketId, fromStatus: "assigned", reason: "duplicate" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        reopenTicket(plumber.ctx, { ticketId, fromStatus: "closed", reason: "No" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        closeTicket(resident.ctx, { ticketId, fromStatus: "assigned", reason: "duplicate" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(confirmResolution(warden.ctx, { ticketId, fromStatus: "resolved" }, deps)),
    ).toBe("FORBIDDEN");
  });
});

describe("immutable history (AC7)", () => {
  // AC7
  it("lists every event in order with actor and note after resolve, close, reopen, resolve", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "First fix" },
      deps,
    );
    await confirmResolution(resident.ctx, { ticketId, fromStatus: "resolved" }, deps);
    await reopenTicket(
      resident.ctx,
      { ticketId, fromStatus: "closed", reason: "It leaks again" },
      deps,
    );
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "reopened", action: "resolve", note: "Second fix" },
      deps,
    );
    const view = await detail(resident.ctx, ticketId);
    expect(view.events.map((event) => event.type)).toEqual([
      "created",
      "assigned",
      "resolved",
      "closed",
      "reopened",
      "resolved",
    ]);
    expect(view.events.map((event) => event.actorRole)).toEqual([
      "owner",
      "warden",
      "maintenance",
      "resident",
      "resident",
      "maintenance",
    ]);
    expect(view.events[2]).toMatchObject({
      note: "First fix",
      fromStatus: "assigned",
      toStatus: "resolved",
    });
    expect(view.events[4]).toMatchObject({ note: "It leaks again", toStatus: "reopened" });
    expect(view.resolutionNote).toBe("Second fix");
  });

  // AC7
  it("refuses UPDATE and DELETE on a ticket event, and DELETE on a ticket, as app_rw and as the owner role", async () => {
    const ticketId = await fresh();
    const attempt = (statement: ReturnType<typeof sql>) =>
      withTenant(site.org, (tx) => tx.execute(statement), database).then(
        () => "ok",
        (error: { cause?: { code?: string }; message?: string }) =>
          error.cause?.code ?? error.message ?? "failed",
      );
    expect(
      await attempt(sql`update ticket_events set note = 'rewritten' where ticket_id = ${ticketId}`),
    ).toBe("42501");
    expect(await attempt(sql`delete from ticket_events where ticket_id = ${ticketId}`)).toBe(
      "42501",
    );
    expect(await attempt(sql`delete from tickets where id = ${ticketId}`)).toBe("42501");
    expect(await attempt(sql`truncate ticket_events`)).toBe("42501");

    // Even the database administrator is stopped by the trigger.
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      await expect(
        admin.query("update ticket_events set note = 'rewritten' where ticket_id = $1", [ticketId]),
      ).rejects.toThrow(/append-only/);
      await expect(
        admin.query("delete from ticket_events where ticket_id = $1", [ticketId]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await admin.end();
    }
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(["created"]);
  });
});

describe("what maintenance sees (AC8, tickets)", () => {
  // AC8
  it("lists exactly the tickets assigned to them, and others are NOT_FOUND", async () => {
    const solo = await newStaff(site.org, "maintenance", [site.p1]);
    const mine = await fresh(true);
    const theirs = await fresh();
    const unassigned = await fresh();
    await assign(mine, solo.membershipId);
    await assign(theirs, warden.membershipId);
    const listed = await listTickets(solo.ctx, { status: "all" }, deps);
    expect(listed.tickets.map((t) => t.id)).toEqual([mine]);
    expect(listed.total).toBe(1);
    for (const id of [theirs, unassigned]) {
      expect(await codeOf(detail(solo.ctx, id))).toBe("NOT_FOUND");
    }
  });

  // AC8
  it("never lets maintenance act on an unassigned or someone else's ticket (NOT_FOUND)", async () => {
    const unassigned = await fresh();
    const theirs = await fresh();
    await assign(theirs, warden.membershipId);
    for (const id of [unassigned, theirs]) {
      expect(
        await codeOf(
          updateTicketStatus(
            plumber.ctx,
            { ticketId: id, fromStatus: "open", action: "start" },
            deps,
          ),
        ),
      ).toBe("NOT_FOUND");
    }
  });

  // AC8
  it("shows the linked resident's display name and nothing else about them", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    const view = await detail(plumber.ctx, ticketId);
    expect(view.residentName).toBe("Portal Resident");
    expect(view.residentId).toBeNull();
    const text = JSON.stringify(view);
    expect(text).not.toContain("@maintenance.example");
    expect(text).not.toContain("+91987");
    expect(Object.keys(view).sort()).toEqual(
      [
        "actions",
        "assigneeInactive",
        "assigneeMembershipId",
        "assigneeName",
        "bedCode",
        "bedId",
        "category",
        "closedAt",
        "createdAt",
        "description",
        "events",
        "id",
        "locationNote",
        "photos",
        "priority",
        "propertyId",
        "propertyName",
        "raisedByRole",
        "residentId",
        "residentName",
        "resolutionNote",
        "resolvedAt",
        "roomId",
        "roomNumber",
        "status",
        "team",
        "title",
      ].sort(),
    );
  });

  // AC8
  it("lets them start and resolve their ticket", async () => {
    const ticketId = await fresh();
    await assign(ticketId);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "start" },
      deps,
    );
    const done = await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "in_progress", action: "resolve", note: "Washer replaced" },
      deps,
    );
    expect(done.status).toBe("resolved");
    expect((await detail(plumber.ctx, ticketId)).actions).toMatchObject({
      start: false,
      resolve: false,
      assign: false,
      close: false,
    });
  });

  // AC8
  it("refuses a resident for start and resolve (FORBIDDEN)", async () => {
    const ticketId = await fresh(true);
    await assign(ticketId);
    for (const action of ["start", "resolve"] as const) {
      expect(
        await codeOf(
          updateTicketStatus(
            resident.ctx,
            { ticketId, fromStatus: "assigned", action, note: "Because" } as never,
            deps,
          ),
        ),
      ).toBe("FORBIDDEN");
    }
  });

  // AC8
  it("hides another organisation's ticket from every action (NOT_FOUND) and changes nothing", async () => {
    const other = await newSite("wfx");
    const foreign = (await raise(other.org.ownerCtx, { propertyId: other.p1 }, deps)).ticketId;
    expect(await codeOf(detail(warden.ctx, foreign))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        closeTicket(
          warden.ctx,
          { ticketId: foreign, fromStatus: "open", reason: "duplicate" },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(setTicketPriority(warden.ctx, { ticketId: foreign, priority: "low" }, deps)),
    ).toBe("NOT_FOUND");
    expect(await eventTypes(other.org.orgId, foreign)).toEqual(["created"]);
  });
});
