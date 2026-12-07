import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { fakeClock } from "@/server/adapters/clock";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import { createRoom, upsertRoomType } from "@/server/inventory/rooms";
import { moreBeds, newBigOrg, newProperty, newResident } from "./allocation";
import { placeStay } from "./billing";
import { grantSupportAccess } from "@/server/support";
import { adminDatabaseUrl } from "./database";
import { ctxOf, database, deps, next, roomDeps, run, setSubscription, type Org } from "./inventory";
import { raise } from "./maintenance";

/**
 * Setup shared by the dashboard-and-reports tests: a fixed clock (10 Jan 2027, 09:30 in India),
 * an organisation on an active plan, properties with beds, and straight writes of the rows a
 * metric counts (holds that expire by the clock, a bed's condition).
 */

/** 10 Jan 2027, 04:00 UTC = 09:30 in Asia/Kolkata. */
export const NOW = "2027-01-10T04:00:00Z";
export const TODAY = "2027-01-10";

export function reportClock(at: string = NOW) {
  return fakeClock(at);
}

export function reportDeps(clock = reportClock()) {
  return {
    database,
    clock,
    limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, DASHBOARD_WINDOW_DAYS: 7 },
  };
}

export async function reportOrg(label: string): Promise<Org> {
  const org = await newBigOrg(label);
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  return org;
}

export {
  createProperty,
  createRoom,
  deps,
  moreBeds,
  newProperty,
  newResident,
  placeStay,
  roomDeps,
};
export { upsertRoomType };

/** A hold on a bed that expires at `expiresAt` (a row as allocation leaves it). */
export async function placeHold(
  org: { orgId: string },
  options: { propertyId: string; bedId: string; expiresAt: string; residentId?: string },
): Promise<string> {
  const residentId = options.residentId ?? (await newResident(org as Org));
  return withTenant(
    org,
    async (tx) => {
      const [row] = await tx
        .insert(schema.stays)
        .values({
          orgId: org.orgId,
          propertyId: options.propertyId,
          residentId,
          bedId: options.bedId,
          kind: "hold",
          status: "active",
          period: `[${TODAY},)`,
          holdExpiresAt: new Date(options.expiresAt),
        })
        .returning({ id: schema.stays.id });
      return row!.id;
    },
    database,
  );
}

export async function setCondition(
  org: { orgId: string },
  bedId: string,
  condition: "ready" | "cleaning" | "maintenance" | "blocked",
): Promise<void> {
  await withTenant(
    org,
    (tx) => tx.update(schema.beds).set({ condition }).where(eq(schema.beds.id, bedId)),
    database,
  );
}

/** Archives a property (it must have no active stay) after stocking it with beds. */
export async function archive(org: Org, propertyId: string): Promise<void> {
  await archiveProperty(org.ownerCtx, { propertyId, reason: "closed" }, deps);
}

export const label = () => `r${next()}`;

/* ===== invoices, tickets and a support operator, for the metrics tests ===== */

export interface InvoiceOptions {
  propertyId: string;
  residentId: string;
  number: string;
  kind?: "cycle" | "adhoc" | "deposit" | "adjustment";
  status?: "issued" | "partially_paid" | "paid" | "void";
  dueDate: string;
  totalPaise: number;
  /** The invoice an adjustment changes. */
  adjusts?: string;
  periodStart?: string;
}

/** An invoice row with its single line, as billing leaves it (the metric only reads the row). */
export async function addInvoice(org: { orgId: string }, options: InvoiceOptions): Promise<string> {
  const kind = options.kind ?? "cycle";
  const status = options.status ?? "issued";
  return withTenant(
    org,
    async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into invoices (org_id, property_id, resident_id, number, kind, status, period_start,
                              issue_date, due_date, total_paise, snapshot, adjusts_invoice_id,
                              adjustment_reason, voided_at)
        values (${org.orgId}, ${options.propertyId}, ${options.residentId}, ${options.number},
                ${kind}, ${status},
                ${kind === "cycle" ? (options.periodStart ?? options.dueDate) : null},
                '2026-12-01', ${options.dueDate}, ${options.totalPaise}, '{}'::jsonb,
                ${options.adjusts ?? null}, ${kind === "adjustment" ? "manual" : null},
                ${status === "void" ? sql`now()` : null})
        returning id`);
      await tx.execute(sql`
        insert into invoice_lines (org_id, invoice_id, kind, description, amount_paise, position)
        values (${org.orgId}, ${rows[0]!.id}, ${kind === "adjustment" ? "adjustment" : "fee"},
                'Line', ${options.totalPaise}, 0)`);
      return rows[0]!.id;
    },
    database,
  );
}

type TicketStatus = "open" | "assigned" | "in_progress" | "resolved" | "closed" | "reopened";

/** A ticket raised by the owner, then moved straight to `status` (the metric reads the row). */
export async function addTicket(
  org: Org,
  options: {
    propertyId: string;
    priority?: "low" | "normal" | "high" | "emergency";
    status?: TicketStatus;
    title?: string;
    createdAt?: string;
  },
): Promise<string> {
  const created = await raise(org.ownerCtx, {
    propertyId: options.propertyId,
    priority: options.priority ?? "normal",
    title: options.title ?? "Broken light",
  });
  const status = options.status ?? "open";
  await withTenant(
    org,
    async (tx) => {
      if (status !== "open") {
        await tx.execute(sql`update tickets set status = ${status} where id = ${created.ticketId}`);
      }
      if (options.createdAt) {
        await tx.execute(
          sql`update tickets set created_at = ${options.createdAt}::timestamptz
               where id = ${created.ticketId}`,
        );
      }
    },
    database,
  );
  return created.ticketId;
}

/** A platform support operator with an active grant in `org`, and the context they act under. */
export async function supportCtx(org: Org) {
  const userId = `supop-${run}-${randomUUID().slice(0, 6)}`;
  const email = `${userId}@platform.example`;
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [userId, email],
    );
    await admin.query(
      `insert into platform_roles (user_id, role) values ($1, 'support_operator')`,
      [userId],
    );
  } finally {
    await admin.end();
  }
  await grantSupportAccess(
    org.ownerCtx,
    { email, hours: 2, reason: "Investigate reports" },
    { database, limits: { SUPPORT_ACCESS_MAX_HOURS: 72 } },
  );
  return ctxOf(userId, org.slug);
}
