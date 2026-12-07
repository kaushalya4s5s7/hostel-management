import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { getTicket } from "@/server/maintenance/tickets";
import {
  assignTicket,
  closeTicket,
  confirmResolution,
  reopenTicket,
  updateTicketStatus,
} from "@/server/maintenance/workflow";
import { codeOf, newStaff, pool } from "../support/inventory";
import { notificationsOf } from "../support/communications";
import {
  maintenanceDeps,
  newResident,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * In-app notices for ticket changes (communications-04, AC10): each event and its recipients,
 * the actor excluded, fixed titles, retries and refused transitions writing nothing, and links
 * that open for the right user only.
 */
afterAll(() => pool.end());

const clock = fakeClock("2026-12-07T10:00:00Z");
const deps = { ...maintenanceDeps, clock };

type Staff = Awaited<ReturnType<typeof newStaff>>;

let site: Site;
let warden: Staff;
let plumber: Staff;
let electrician: Staff;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;
let otherResident: Awaited<ReturnType<typeof newResidentAccount>>;

beforeAll(async () => {
  site = await newSite("tn");
  warden = await newStaff(site.org, "warden", [site.p1]);
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
  electrician = await newStaff(site.org, "maintenance", [site.p1]);
  resident = await newResidentAccount(site.org, site.p1);
  otherResident = await newResidentAccount(site.org, site.p1);
});

/** A fresh open ticket linked to the resident. */
async function fresh(linked: { residentId: string } | null = resident) {
  const { ticketId } = await raise(
    site.org.ownerCtx,
    { propertyId: site.p1, ...(linked ? { residentId: linked.residentId } : {}) },
    deps,
  );
  return ticketId;
}

const assign = (ticketId: string, to: Staff, from: "open" | "assigned" = "open") =>
  assignTicket(
    warden.ctx,
    { ticketId, assigneeMembershipId: to.membershipId, fromStatus: from },
    deps,
  );

const eventOf = (note: { dedup_key: string }) => Number(note.dedup_key.split(":").pop());

/** The ticket's notifications for a user, in event order (the fake clock stands still). */
const notesFor = async (userId: string, ticketId: string) =>
  (await notificationsOf(site.org.orgId, { userId }))
    .filter((n) => n.dedup_key.startsWith(`ticket:${ticketId}:`))
    .sort((a, b) => eventOf(a) - eventOf(b));

describe("ticket notifications (AC10)", () => {
  // AC10
  it("assigning notifies the assignee and the linked resident, never the actor", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    const forPlumber = await notesFor(plumber.userId, ticketId);
    expect(forPlumber).toHaveLength(1);
    expect(forPlumber[0]).toMatchObject({
      kind: "ticket_update",
      title: "A complaint was assigned to you",
      link: `/o/${site.org.slug}/maintenance/${ticketId}`,
      body: null,
      read_at: null,
    });
    expect(forPlumber[0]!.dedup_key).toMatch(new RegExp(`^ticket:${ticketId}:event:\\d+$`));
    const forResident = await notesFor(resident.userId, ticketId);
    expect(forResident).toHaveLength(1);
    expect(forResident[0]).toMatchObject({
      title: "Your complaint was assigned",
      link: `/portal/complaints/${ticketId}`,
    });
    expect(await notesFor(warden.userId, ticketId)).toHaveLength(0);
  });

  // AC10
  it("reassigning notifies the new assignee", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    await assign(ticketId, electrician, "assigned");
    expect(await notesFor(electrician.userId, ticketId)).toHaveLength(1);
    expect((await notesFor(electrician.userId, ticketId))[0]!.title).toBe(
      "A complaint was assigned to you",
    );
    // The earlier assignee is not told about the reassignment.
    expect(await notesFor(plumber.userId, ticketId)).toHaveLength(1);
  });

  // AC10
  it("resolving notifies the resident, and the person who resolved it is not notified", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "Fixed the washer" },
      deps,
    );
    const forResident = await notesFor(resident.userId, ticketId);
    expect(forResident.map((n) => n.title)).toEqual([
      "Your complaint was assigned",
      "Your complaint was resolved",
    ]);
    // The plumber got the assignment notice, and nothing for their own resolve.
    expect((await notesFor(plumber.userId, ticketId)).map((n) => n.title)).toEqual([
      "A complaint was assigned to you",
    ]);
  });

  // AC10
  it("a staff close notifies the resident; the resident's own confirm notifies nobody", async () => {
    const closed = await fresh();
    await closeTicket(
      warden.ctx,
      { ticketId: closed, fromStatus: "open", reason: "duplicate" },
      deps,
    );
    expect((await notesFor(resident.userId, closed)).map((n) => n.title)).toEqual([
      "Your complaint was closed",
    ]);

    const confirmed = await fresh();
    await assign(confirmed, plumber);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId: confirmed, fromStatus: "assigned", action: "resolve", note: "Done" },
      deps,
    );
    const before = (await notesFor(resident.userId, confirmed)).length;
    const staffBefore = (await notesFor(plumber.userId, confirmed)).length;
    await confirmResolution(resident.ctx, { ticketId: confirmed, fromStatus: "resolved" }, deps);
    expect((await notesFor(resident.userId, confirmed)).length).toBe(before);
    expect((await notesFor(plumber.userId, confirmed)).length).toBe(staffBefore);
  });

  // AC10
  it("a resident's reopen notifies the assignee only; a staff reopen notifies nobody", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "Done" },
      deps,
    );
    await reopenTicket(
      resident.ctx,
      { ticketId, fromStatus: "resolved", reason: "Still leaking" },
      deps,
    );
    const forPlumber = await notesFor(plumber.userId, ticketId);
    expect(forPlumber.map((n) => n.title)).toEqual([
      "A complaint was assigned to you",
      "A complaint you worked on was reopened",
    ]);
    expect(forPlumber[1]!.link).toBe(`/o/${site.org.slug}/maintenance/${ticketId}`);
    const residentCount = (await notesFor(resident.userId, ticketId)).length;
    expect(residentCount).toBe(2);

    // Resolve again, then the warden reopens it: no new notification for anyone.
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "reopened", action: "resolve", note: "Again" },
      deps,
    );
    const afterResolve = {
      plumber: (await notesFor(plumber.userId, ticketId)).length,
      resident: (await notesFor(resident.userId, ticketId)).length,
    };
    await reopenTicket(
      warden.ctx,
      { ticketId, fromStatus: "resolved", reason: "Office check" },
      deps,
    );
    expect({
      plumber: (await notesFor(plumber.userId, ticketId)).length,
      resident: (await notesFor(resident.userId, ticketId)).length,
    }).toEqual(afterResolve);
  });

  // AC10
  it("writes nothing for a retried transition or one refused as INVALID_TRANSITION", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    const count = async () =>
      (await notesFor(plumber.userId, ticketId)).length +
      (await notesFor(resident.userId, ticketId)).length;
    const before = await count();
    // The same request again returns the ticket unchanged and adds no event, so no notification.
    expect(await assign(ticketId, plumber)).toMatchObject({ changed: false });
    expect(await count()).toBe(before);
    // A refused transition (a stale from-status) writes none either.
    expect(await codeOf(assign(ticketId, electrician, "open"))).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(
        closeTicket(warden.ctx, { ticketId, fromStatus: "assigned" }, deps), // needs a reason
      ),
    ).toBe("VALIDATION_FAILED");
    expect(await count()).toBe(before);
  });

  // AC10
  it("notifies no resident without a portal account, and nobody when staff raise or self-assign", async () => {
    const noPortal = await newResident(site.org, "+919880001111", site.p1);
    const ticketId = await fresh({ residentId: noPortal });
    await assign(ticketId, plumber);
    expect(await notesFor(plumber.userId, ticketId)).toHaveLength(1);
    const everything = await notificationsOf(site.org.orgId);
    expect(everything.filter((n) => n.dedup_key.startsWith(`ticket:${ticketId}:`))).toHaveLength(1);

    // Maintenance raises a ticket for themselves: created and self-assigned, no notice.
    const own = await raise(plumber.ctx, { propertyId: site.p1 }, deps);
    expect(await notesFor(plumber.userId, own.ticketId)).toHaveLength(0);
  });

  // AC10
  it("uses only the fixed sentences: no ticket title, description or note", async () => {
    const { ticketId } = await raise(
      site.org.ownerCtx,
      {
        propertyId: site.p1,
        residentId: resident.residentId,
        title: "Mrs Sharma room 204 phone 9876543210",
        description: "Secret description with private detail",
      },
      deps,
    );
    await assign(ticketId, plumber);
    await updateTicketStatus(
      plumber.ctx,
      { ticketId, fromStatus: "assigned", action: "resolve", note: "private note 9876543210" },
      deps,
    );
    const all = [
      ...(await notesFor(plumber.userId, ticketId)),
      ...(await notesFor(resident.userId, ticketId)),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const note of all) {
      expect(`${note.title} ${note.body ?? ""}`).not.toMatch(
        /Sharma|204|9876543210|Secret|private/,
      );
      expect([
        "A complaint was assigned to you",
        "Your complaint was assigned",
        "Your complaint was resolved",
      ]).toContain(note.title);
    }
  });

  // AC10
  it("links to a page that opens for the recipient and is NOT_FOUND for another user", async () => {
    const ticketId = await fresh();
    await assign(ticketId, plumber);
    expect(await getTicket(resident.ctx, { ticketId }, deps)).toMatchObject({ id: ticketId });
    expect(await getTicket(plumber.ctx, { ticketId }, deps)).toMatchObject({ id: ticketId });
    expect(await codeOf(getTicket(otherResident.ctx, { ticketId }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(getTicket(electrician.ctx, { ticketId }, deps))).toBe("NOT_FOUND");
  });
});
