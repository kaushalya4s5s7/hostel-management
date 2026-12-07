import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { createProperty } from "@/server/inventory/properties";
import { createRoom, upsertRoomType } from "@/server/inventory/rooms";
import { createTicket } from "@/server/maintenance/tickets";
import type { MaintenanceDeps } from "@/server/maintenance/common";
import { createResident } from "@/server/residents/residents";
import * as schema from "@/server/db/schema";
import { resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import {
  database,
  deps as inventoryDeps,
  newOrg,
  newStaff,
  next,
  roomDeps,
  run,
  type Org,
} from "./inventory";

/**
 * Setup shared by the maintenance tests: an organisation with a property, a room with beds, a
 * second property, and helpers to raise tickets, read them back as the database holds them and
 * count audit rows. Services get the test pool (and any clock or limits) through `MaintenanceDeps`.
 */
export const maintenanceDeps: MaintenanceDeps = {
  database,
  limits: {
    PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    MAX_UPLOAD_BYTES: 1000,
    TICKET_MAX_PHOTOS: 3,
    TICKET_REOPEN_DAYS: 7,
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
    // billing (jobs and outbox): emergency mail now goes through jobs (KD70).
    JOB_MAX_ATTEMPTS: 5,
    JOB_BATCH_SECONDS: 40,
    JOB_KICK_SECONDS: 10,
  },
};

export interface Site {
  org: Org;
  p1: string;
  p2: string;
  /** A room of P1 with three beds. */
  room1: string;
  bed1: string;
  bed2: string;
  /** A room of P2. */
  room2: string;
  bed3: string;
}

/** An organisation with two properties; P1 has a room and beds, P2 a room and a bed. */
export async function newSite(label: string): Promise<Site> {
  const org = await newOrg(label);
  const base = { name: `${label} House`, address: "1 Test Road", mode: "pg" as const };
  const p1 = (await createProperty(org.ownerCtx, { ...base, code: "MP1" }, inventoryDeps))
    .propertyId;
  const p2 = (
    await createProperty(
      org.ownerCtx,
      { ...base, name: `${label} Annexe`, code: "MP2" },
      inventoryDeps,
    )
  ).propertyId;
  const typeOf = async (propertyId: string) =>
    (
      await upsertRoomType(
        org.ownerCtx,
        { propertyId, name: "Triple", capacity: 3, amenities: [] },
        roomDeps,
      )
    ).roomTypeId;
  const r1 = await createRoom(
    org.ownerCtx,
    { propertyId: p1, number: "101", roomTypeId: await typeOf(p1) },
    roomDeps,
  );
  const r2 = await createRoom(
    org.ownerCtx,
    { propertyId: p2, number: "201", roomTypeId: await typeOf(p2) },
    roomDeps,
  );
  return {
    org,
    p1,
    p2,
    room1: r1.roomId,
    bed1: r1.bedIds[0]!,
    bed2: r1.bedIds[1]!,
    room2: r2.roomId,
    bed3: r2.bedIds[0]!,
  };
}

export type StaffCtx = Awaited<ReturnType<typeof newStaff>>;

type CreateInput = Parameters<typeof createTicket>[1];

/** Raises a ticket with sensible defaults; `idempotencyKey` is fresh unless given. */
export function raise(
  ctx: Parameters<typeof createTicket>[0],
  input: Partial<CreateInput> & { propertyId: string },
  deps: MaintenanceDeps = maintenanceDeps,
) {
  return createTicket(
    ctx,
    {
      category: "plumbing",
      priority: "normal",
      title: "Leaking tap",
      description: "The tap in the bathroom drips all night.",
      idempotencyKey: randomUUID(),
      ...input,
    } as CreateInput,
    deps,
  );
}

/** A resident record (no account) with a preferred property. */
export async function newResident(
  org: Org,
  phone: string,
  preferredPropertyId?: string,
  name = `Resident ${phone}`,
) {
  return (
    await createResident(
      org.ownerCtx,
      { fullName: name, phone, ...(preferredPropertyId ? { preferredPropertyId } : {}) },
      { database },
    )
  ).residentId;
}

/** Audit rows of an action for an entity, as the database holds them. */
export async function auditCount(orgId: string, action: string, entityId?: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log
             where org_id = ${orgId} and action = ${action}
               and (${entityId ?? null}::text is null or entity_id = ${entityId ?? null})`,
      ),
    database,
  );
  return rows[0]!.n;
}

/** Event types of a ticket in timeline order. */
export async function eventTypes(orgId: string, ticketId: string): Promise<string[]> {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ type: string }>(
        sql`select type from ticket_events where ticket_id = ${ticketId} order by id`,
      ),
    database,
  );
  return rows.map((row) => row.type);
}

/**
 * A resident with an account: user, resident membership and a linked resident record (preferred
 * property optional), plus the portal context `getPortalCtx` builds for them.
 */
export async function newResidentAccount(
  org: Org,
  preferredPropertyId: string | null,
  name = "Portal Resident",
): Promise<{ userId: string; residentId: string; membershipId: string; ctx: Ctx }> {
  const userId = `resident-${run}-${next()}`;
  await database.insert(schema.user).values({
    id: userId,
    name,
    email: `${userId}@maintenance.example`,
    emailVerified: true,
  });
  const { residentId, membershipId } = await withTenant(
    { orgId: org.orgId },
    async (tx) => {
      const [membership] = await tx
        .insert(schema.memberships)
        .values({ orgId: org.orgId, userId, role: "resident", allProperties: false })
        .returning({ id: schema.memberships.id });
      const [resident] = await tx
        .insert(schema.residents)
        .values({
          orgId: org.orgId,
          userId,
          fullName: name,
          nameNormalized: name.toLowerCase(),
          email: `${userId}@maintenance.example`,
          phoneE164: `+91987${String(next()).padStart(7, "0")}`,
          preferredPropertyId,
        })
        .returning({ id: schema.residents.id });
      return { residentId: resident!.id, membershipId: membership!.id };
    },
    database,
  );
  const portal = await resolvePortalCtx(database, {
    sessionId: `s-${userId}`,
    userId,
    name,
    email: `${userId}@maintenance.example`,
    emailVerified: true,
    twoFactorEnabled: false,
    activeMembershipId: null,
  });
  if (portal.status !== "ok") throw new Error("no portal ctx");
  return { userId, residentId, membershipId, ctx: portal.ctx };
}

/** Runs a raw statement on the tickets of an organisation as app_rw (test setup only). */
export async function setTicket(
  orgId: string,
  ticketId: string,
  set: Partial<typeof schema.tickets.$inferInsert>,
) {
  await withTenant(
    { orgId },
    (tx) =>
      tx
        .update(schema.tickets)
        .set(set)
        .where(sql`${schema.tickets.id} = ${ticketId}`),
    database,
  );
}
