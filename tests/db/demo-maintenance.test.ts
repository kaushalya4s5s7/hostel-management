import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { resolveCtx, resolvePortalCtx, type SessionUser } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoMaintenance } from "@/server/maintenance/demo";
import { listTasks } from "@/server/maintenance/tasks";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";

/**
 * The demo tickets and tasks (maintenance-05, AC15), against the real database as app_rw: after
 * the seed the demo organisation has tickets in every status (one emergency, one reopened with
 * its earlier history) and three tasks (one overdue); seeding twice changes nothing; the demo
 * maintenance account sees its assigned work and the demo resident their own complaints.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const site: DemoSite = {
  name: `Demo Maintenance ${run}`,
  slug: `demo-mnt-${run}`,
  emailDomain: `demo-mnt-${run}.example`,
};
const deps = { database, limits: { PAGE_SIZE: 50, MAX_PAGE_SIZE: 100, TICKET_REOPEN_DAYS: 7 } };

async function seed() {
  const demo = await seedDemo(database, site);
  const account = (role: string) => demo.accounts.find((a) => a.role === role)!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: account("resident").userId,
    residentEmail: account("resident").email,
    emailDomain: site.emailDomain,
  });
  const result = await seedDemoMaintenance(database, {
    orgId: demo.orgId,
    maintenanceUserId: account("maintenance").userId,
    wardenUserId: account("warden").userId,
    residentUserId: account("resident").userId,
  });
  return { demo, account, result };
}

const session = (userId: string, email: string): SessionUser => ({
  sessionId: `s-${userId}`,
  userId,
  name: userId,
  email,
  emailVerified: true,
  twoFactorEnabled: true,
  activeMembershipId: null,
});

/** Everything the seed writes, as counts and a content fingerprint. */
async function snapshot(orgId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const rows = async (query: ReturnType<typeof sql>) =>
        (await tx.execute<Record<string, string | number>>(query)).rows;
      return {
        tickets: await rows(
          sql`select idempotency_key, status, priority, updated_at::text as updated_at
                from tickets where org_id = ${orgId} order by idempotency_key`,
        ),
        events: await rows(
          sql`select ticket_id, id, type from ticket_events where org_id = ${orgId} order by id`,
        ),
        tasks: await rows(
          sql`select idempotency_key, status, due_on::text as due_on, updated_at::text as updated_at
                from tasks where org_id = ${orgId} order by idempotency_key`,
        ),
        documents: await rows(
          sql`select count(*)::int as n from documents where org_id = ${orgId}
               and owner_type = 'ticket'`,
        ),
        audit: await rows(
          sql`select count(*)::int as n from audit_log where org_id = ${orgId}
               and (action like 'ticket.%' or action like 'task.%')`,
        ),
      };
    },
    database,
  );
}

describe("demo maintenance seed (AC15)", () => {
  // AC15
  it("creates tickets in every status, one emergency, one reopened with history, and 3 tasks (one overdue)", async () => {
    const { demo, account, result } = await seed();
    expect(result).toEqual({ ticketsCreated: 7, tasksCreated: 3 });
    const owner = await resolveCtx(
      database,
      session(account("owner").userId, account("owner").email),
      site.slug,
    );
    if (owner.status !== "ok") throw new Error("no owner context");
    const all = await listTickets(owner.ctx, { status: "all" }, deps);
    expect(new Set(all.tickets.map((t) => t.status))).toEqual(
      new Set(["open", "assigned", "in_progress", "resolved", "closed", "reopened"]),
    );
    expect(all.tickets.filter((t) => t.priority === "emergency")).toHaveLength(1);

    const reopened = all.tickets.find((t) => t.status === "reopened")!;
    const detail = await getTicket(owner.ctx, { ticketId: reopened.id }, deps);
    expect(detail.events.map((event) => event.type)).toEqual([
      "created",
      "assigned",
      "started",
      "resolved",
      "closed",
      "reopened",
    ]);
    expect(detail.photos).toEqual([]);

    const tasks = await listTasks(owner.ctx, { status: "all" }, deps);
    expect(tasks.tasks).toHaveLength(3);
    expect(tasks.tasks.filter((t) => t.overdue)).toHaveLength(1);
    const snap = await snapshot(demo.orgId);
    expect(snap.documents[0]).toEqual({ n: 0 });
    expect(snap.audit[0]).toEqual({ n: 0 });
  });

  // AC15
  it("changes nothing when seeded again", async () => {
    const { demo } = await seed();
    const before = await snapshot(demo.orgId);
    const again = await seed();
    expect(again.result).toEqual({ ticketsCreated: 0, tasksCreated: 0 });
    expect(await snapshot(demo.orgId)).toEqual(before);
  });

  // AC15
  it("shows the demo maintenance account its assigned work and the demo resident their complaints", async () => {
    const { account } = await seed();
    const maintenance = await resolveCtx(
      database,
      session(account("maintenance").userId, account("maintenance").email),
      site.slug,
    );
    if (maintenance.status !== "ok") throw new Error("no maintenance context");
    const mine = await listTickets(maintenance.ctx, {}, deps);
    // Assigned to them and not closed: the emergency, the Wi-Fi, the geyser, the desk, the leak.
    expect(mine.tickets).toHaveLength(5);
    expect(mine.tickets[0]!.priority).toBe("emergency");
    const myTasks = await listTasks(maintenance.ctx, {}, deps);
    expect(myTasks.tasks).toHaveLength(2);
    expect(myTasks.tasks[0]!.overdue).toBe(true);

    const resident = await resolvePortalCtx(
      database,
      session(account("resident").userId, account("resident").email),
    );
    if (resident.status !== "ok") throw new Error("no portal context");
    const complaints = await listTickets(resident.ctx, { status: "all" }, deps);
    expect(complaints.tickets.map((t) => t.title).sort()).toEqual(
      [
        "Sparking socket near the bed",
        "Geyser not heating",
        "Wobbly desk",
        "Leak under the wash basin",
      ].sort(),
    );
  });
});
