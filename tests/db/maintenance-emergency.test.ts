import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { tickets } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { routeEmergency } from "@/server/maintenance/emergency";
import { createMailDelivery } from "@/server/mail";
import { createCaptureMailer } from "@/server/mail/capture";
import type { MailMessage, Mailer } from "@/server/mail/message";
import { assignTicket, setTicketPriority } from "@/server/maintenance/workflow";
import { getTicket } from "@/server/maintenance/tickets";
import { adminDatabaseUrl } from "../support/database";
import { database, newStaff, pool } from "../support/inventory";
import {
  eventTypes,
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * Emergency routing against the real database (maintenance-04): AC11 (the event in the same
 * transaction, one mail per distinct owner, admin, warden of the property plus the assignee,
 * nobody else, no personal data, once per escalation, a failing mail backend leaves the ticket).
 */
afterAll(() => pool.end());

let site: Site;
let sent: MailMessage[];
const deps = () => ({
  ...maintenanceDeps,
  deliver: async (message: MailMessage) => {
    sent.push(message);
    return true;
  },
});

let admin: Awaited<ReturnType<typeof newStaff>>;
let warden: Awaited<ReturnType<typeof newStaff>>;
let wardenP2: Awaited<ReturnType<typeof newStaff>>;
let accountant: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;
let idle: Awaited<ReturnType<typeof newStaff>>;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;

beforeAll(async () => {
  site = await newSite("emerg");
  admin = await newStaff(site.org, "admin", "all");
  warden = await newStaff(site.org, "warden", [site.p1]);
  wardenP2 = await newStaff(site.org, "warden", [site.p2]);
  accountant = await newStaff(site.org, "accountant", "all");
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
  idle = await newStaff(site.org, "maintenance", [site.p1]);
  resident = await newResidentAccount(site.org, site.p1, "Emergency Resident");
});

/** The outbox rows of a ticket's emergency mail, read as the administrator (RLS bypassed). */
async function mailJobs(ticketId: string) {
  const client = new Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      attempts: number;
      last_error: string | null;
      payload: { ticketId: string; userId: string };
      dedup_key: string;
    }>(
      `select id, status, attempts, last_error, payload, dedup_key from jobs
        where type = 'maintenance.emergency_mail' and payload->>'ticketId' = $1 order by dedup_key`,
      [ticketId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

const ownerEmail = async () => {
  const { rows } = await withTenant(
    site.org,
    (tx) =>
      tx.execute<{ email: string }>(sql`select email from "user" where id = ${site.org.ownerId}`),
    database,
  );
  return rows[0]!.email;
};
const emailOf = (staff: { userId: string }) => `${staff.userId}@inventory.example`;
const recipients = () => sent.map((mail) => mail.to).sort();

describe("routing an emergency (AC11)", () => {
  beforeAll(() => {
    sent = [];
  });

  // AC11
  it("writes the event in the transaction and mails the property's managers, once each", async () => {
    sent = [];
    const { ticketId } = await raise(
      warden.ctx,
      {
        propertyId: site.p1,
        roomId: site.room1,
        priority: "emergency",
        category: "electrical",
        title: "Sparking socket",
        locationNote: "Near the bed",
      },
      deps(),
    );
    expect(await eventTypes(site.org.orgId, ticketId)).toEqual(["created", "emergency_routed"]);
    // KD70, AC3: one outbox job per distinct recipient, written in the ticket's transaction and
    // sent by the kick after commit; payloads hold ids only.
    const jobs = await mailJobs(ticketId);
    expect(jobs).toHaveLength(3);
    expect(jobs.map((job) => job.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    for (const job of jobs) {
      expect(Object.keys(job.payload).sort()).toEqual(["ticketId", "userId"]);
      expect(job.dedup_key).toMatch(new RegExp(`^emergency:${ticketId}:1:`));
    }
    expect(new Set(jobs.map((job) => job.payload.userId)).size).toBe(3);
    // Owner, admin and the warden herself (a warden scoped to P1); nobody else.
    expect(recipients()).toEqual([await ownerEmail(), emailOf(admin), emailOf(warden)].sort());
    const event = (await getTicket(warden.ctx, { ticketId }, maintenanceDeps)).events[1]!;
    expect(event.note).toBe("Emergency alert sent to 3 people");
    for (const mail of sent) {
      expect(mail.kind).toBe("ticket_emergency");
      expect(mail.orgId).toBe(site.org.orgId);
      expect(mail.demo).toBe(false);
      expect(mail.text).toContain("Sparking socket");
      expect(mail.text).toContain("Room 101");
      expect(mail.text).toContain(`/o/${site.org.slug}/maintenance/${ticketId}`);
    }
  });

  // AC11
  it("sends nothing to a warden of another property, an accountant, an unassigned maintenance member or a resident", async () => {
    sent = [];
    await raise(admin.ctx, { propertyId: site.p1, priority: "emergency" }, deps());
    const to = recipients();
    for (const person of [wardenP2, accountant, plumber, idle, resident]) {
      expect(to).not.toContain(emailOf(person));
    }
    expect(to).toHaveLength(3);
  });

  // AC11
  it("includes the assignee when a maintenance member raises an emergency themselves", async () => {
    sent = [];
    await raise(plumber.ctx, { propertyId: site.p1, priority: "emergency" }, deps());
    expect(recipients()).toContain(emailOf(plumber));
    expect(sent).toHaveLength(4);
  });

  // AC11
  it("carries no description, phone or email of the resident", async () => {
    sent = [];
    await raise(
      warden.ctx,
      {
        propertyId: site.p1,
        priority: "emergency",
        residentId: resident.residentId,
        description: "SECRET-DESCRIPTION: the resident says call her on the other number",
        title: "Gas smell",
      },
      deps(),
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const mail of sent) {
      const everything = [mail.subject, mail.text, mail.html ?? ""].join("\n");
      expect(everything).not.toContain("SECRET-DESCRIPTION");
      expect(everything).not.toContain("+91987");
      expect(everything).not.toContain("@maintenance.example");
      expect(everything).not.toContain("Emergency Resident");
      expect(everything).not.toMatch(/token/i);
    }
  });

  // AC11
  it("sends nothing for a create retried with the same key", async () => {
    sent = [];
    const key = randomUUID();
    const first = await raise(
      warden.ctx,
      { propertyId: site.p1, priority: "emergency", idempotencyKey: key },
      deps(),
    );
    const afterFirst = sent.length;
    expect(afterFirst).toBe(3);
    const second = await raise(
      warden.ctx,
      { propertyId: site.p1, priority: "emergency", idempotencyKey: key },
      deps(),
    );
    expect(second).toEqual({ ticketId: first.ticketId, created: false });
    expect(sent).toHaveLength(afterFirst);
    expect(
      (await eventTypes(site.org.orgId, first.ticketId)).filter((t) => t === "emergency_routed"),
    ).toHaveLength(1);
  });

  // AC11
  it("routes when a ticket is raised to emergency (assignee included), not on a repeat; lowering then raising again routes again", async () => {
    sent = [];
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1 }, deps());
    await assignTicket(
      warden.ctx,
      { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
      maintenanceDeps,
    );
    expect(sent).toHaveLength(0);

    const up = await setTicketPriority(warden.ctx, { ticketId, priority: "emergency" }, deps());
    expect(up.changed).toBe(true);
    expect(recipients()).toEqual(
      [await ownerEmail(), emailOf(admin), emailOf(warden), emailOf(plumber)].sort(),
    );
    expect(await eventTypes(site.org.orgId, ticketId)).toContain("emergency_routed");

    // The same request again: a no-op, nothing more.
    const again = await setTicketPriority(warden.ctx, { ticketId, priority: "emergency" }, deps());
    expect(again.changed).toBe(false);
    expect(sent).toHaveLength(4);

    // Lower, then raise: routed again.
    await setTicketPriority(warden.ctx, { ticketId, priority: "normal" }, deps());
    expect(sent).toHaveLength(4);
    await setTicketPriority(warden.ctx, { ticketId, priority: "emergency" }, deps());
    expect(sent).toHaveLength(8);
    expect(
      (await eventTypes(site.org.orgId, ticketId)).filter((t) => t === "emergency_routed"),
    ).toHaveLength(2);
  });

  // AC11
  it("does not route a change to a priority other than emergency", async () => {
    sent = [];
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1 }, deps());
    await setTicketPriority(warden.ctx, { ticketId, priority: "high" }, deps());
    expect(sent).toHaveLength(0);
    expect(await eventTypes(site.org.orgId, ticketId)).not.toContain("emergency_routed");
  });
});

describe("delivery (AC11)", () => {
  // AC11
  it("leaves the ticket created when the mail function throws", async () => {
    const { ticketId, created } = await raise(
      warden.ctx,
      { propertyId: site.p1, priority: "emergency" },
      {
        ...maintenanceDeps,
        deliver: async () => {
          throw new Error("SES is down");
        },
      },
    );
    expect(created).toBe(true);
    expect((await getTicket(warden.ctx, { ticketId }, maintenanceDeps)).status).toBe("open");
    expect(await eventTypes(site.org.orgId, ticketId)).toContain("emergency_routed");
    // The failed sends are kept for a retry, with the error class only (never the message).
    const jobs = await mailJobs(ticketId);
    expect(jobs).toHaveLength(3);
    for (const job of jobs) {
      expect([job.status, job.attempts, job.last_error]).toEqual(["queued", 1, "Error"]);
    }
  });

  // AC11
  it("leaves the ticket created when the mail backend throws (sendMail never throws)", async () => {
    const failing: Mailer = {
      send: async () => {
        throw new Error("backend unavailable");
      },
    };
    const logged: unknown[] = [];
    const delivery = createMailDelivery({
      backend: failing,
      capture: createCaptureMailer(() => database),
      log: () => ({ error: (...args: unknown[]) => logged.push(args) }) as never,
    });
    const { ticketId } = await raise(
      warden.ctx,
      { propertyId: site.p1, priority: "emergency" },
      { ...maintenanceDeps, deliver: delivery },
    );
    expect((await getTicket(warden.ctx, { ticketId }, maintenanceDeps)).priority).toBe("emergency");
    // Logged by kind and organisation, without an address.
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).toContain("mail.send_failed");
    expect(JSON.stringify(logged)).not.toContain("@inventory.example");
  });

  // AC11
  it("marks the mail of a demo organisation as demo, so it is captured and never sent", async () => {
    const demoSite = await newSite("emergdemo");
    const client = new Client({ connectionString: adminDatabaseUrl() });
    await client.connect();
    try {
      await client.query("update organizations set is_demo = true where id = $1", [
        demoSite.org.orgId,
      ]);
    } finally {
      await client.end();
    }
    const demoMail: MailMessage[] = [];
    await raise(
      demoSite.org.ownerCtx,
      { propertyId: demoSite.p1, priority: "emergency" },
      {
        ...maintenanceDeps,
        deliver: async (message) => {
          demoMail.push(message);
          return true;
        },
      },
    );
    expect(demoMail).toHaveLength(1);
    expect(demoMail[0]!.demo).toBe(true);
  });
});

describe("the outbox (AC3, KD70)", () => {
  // AC3
  it("retries a failing send and then delivers one mail per recipient", async () => {
    sent = [];
    let failing = true;
    const flaky = async (message: MailMessage) => {
      if (failing) throw new Error(`SES is down for ${message.to}`);
      sent.push(message);
      return true;
    };
    const { ticketId } = await raise(
      warden.ctx,
      { propertyId: site.p1, priority: "emergency" },
      { ...maintenanceDeps, deliver: flaky },
    );
    expect(sent).toHaveLength(0);
    expect((await mailJobs(ticketId)).map((job) => job.status)).toEqual([
      "queued",
      "queued",
      "queued",
    ]);

    // Not due yet (backoff of two minutes): a runner call a minute later does nothing. The
    // runner is limited to this ticket's jobs: earlier tests of the file left others queued.
    const only = (await mailJobs(ticketId)).map((job) => job.id);
    failing = false;
    const soon = await runJobs({
      budgetMs: 5000,
      only,
      orgId: site.org.orgId,
      clock: fakeClock(new Date(Date.now() + 60_000)),
      database,
      limits: maintenanceDeps.limits,
      services: { deliver: flaky, baseUrl: "http://127.0.0.1:3000" },
    });
    expect(soon.processed).toBe(0);
    expect(sent).toHaveLength(0);

    // Due: the runner sends exactly one mail per recipient.
    await runJobs({
      budgetMs: 5000,
      only,
      orgId: site.org.orgId,
      clock: fakeClock(new Date(Date.now() + 5 * 60_000)),
      database,
      limits: maintenanceDeps.limits,
      services: { deliver: flaky, baseUrl: "http://127.0.0.1:3000" },
    });
    expect(recipients()).toEqual([await ownerEmail(), emailOf(admin), emailOf(warden)].sort());
    expect((await mailJobs(ticketId)).map((job) => [job.status, job.attempts])).toEqual([
      ["succeeded", 1],
      ["succeeded", 1],
      ["succeeded", 1],
    ]);

    // A second runner call sends nothing more.
    await runJobs({
      budgetMs: 5000,
      only,
      orgId: site.org.orgId,
      clock: fakeClock(new Date(Date.now() + 10 * 60_000)),
      database,
      limits: maintenanceDeps.limits,
      services: { deliver: flaky },
    });
    expect(sent).toHaveLength(3);
  });

  // AC3
  it("leaves no job and sends no mail when the ticket's transaction rolls back", async () => {
    sent = [];
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1 }, deps());
    const before = (await eventTypes(site.org.orgId, ticketId)).length;
    await expect(
      withTenant(
        warden.ctx,
        async (tx) => {
          const [row] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
          const ids = await routeEmergency(tx, warden.ctx, row!, deps());
          expect(ids).toHaveLength(3);
          throw new Error("the ticket change failed after routing");
        },
        database,
      ),
    ).rejects.toThrow("the ticket change failed");
    expect(await mailJobs(ticketId)).toHaveLength(0);
    expect((await eventTypes(site.org.orgId, ticketId)).length).toBe(before);
    // Nothing to kick, and a runner call finds nothing to send.
    await runJobs({
      budgetMs: 2000,
      orgId: site.org.orgId,
      database,
      limits: maintenanceDeps.limits,
      services: { deliver: deps().deliver },
    });
    expect(sent).toHaveLength(0);
  });

  // AC3
  it("routes again, with new jobs, when a ticket is lowered and raised again (each routing is its own set)", async () => {
    sent = [];
    const { ticketId } = await raise(warden.ctx, { propertyId: site.p1 }, deps());
    await setTicketPriority(warden.ctx, { ticketId, priority: "emergency" }, deps());
    await setTicketPriority(warden.ctx, { ticketId, priority: "normal" }, deps());
    await setTicketPriority(warden.ctx, { ticketId, priority: "emergency" }, deps());
    const jobs = await mailJobs(ticketId);
    expect(jobs).toHaveLength(6);
    expect(new Set(jobs.map((job) => job.dedup_key.split(":")[2]))).toEqual(new Set(["1", "2"]));
    expect(sent).toHaveLength(6);
  });
});
