import { sql } from "drizzle-orm";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { createProperty } from "@/server/inventory/properties";
import { createRoom, upsertRoomType } from "@/server/inventory/rooms";
import { createResident } from "@/server/residents/residents";
import * as schema from "@/server/db/schema";
import type { AuthzCtx } from "@/server/identity/authorize";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { database, deps, newOrg, next, roomDeps, run, setPlan, type Org } from "./inventory";

/**
 * Setup shared by the allocation tests (feature 4): a property with a room of beds, residents,
 * a clock that stands still, and straight reads of the stays and audit rows a test asserts on.
 */

/** 7 Dec 2026, 10:00 UTC = 3:30 pm in Asia/Kolkata: "today" is 2026-12-07 in a property. */
export const START = "2026-12-07T10:00:00Z";
export const TODAY = "2026-12-07";

export function newClock(at: string = START) {
  return fakeClock(at);
}

/** Deps for the allocation services: the shared pool and the test's own clock. */
export function allocDeps(clock = newClock()) {
  return { database, clock };
}

/** An organisation on a plan big enough for the test (the free plan caps beds). */
export async function newBigOrg(label: string): Promise<Org> {
  const org = await newOrg(label);
  await setPlan(org, "business");
  return org;
}

/** A property with one room of `bedCount` ready beds (and its room type). */
export async function newProperty(
  org: Org,
  code: string,
  bedCount = 4,
  extra: {
    holdHours?: number;
    billingDay?: number;
    graceDays?: number;
    lateFeeRupees?: number;
  } = {},
): Promise<{ propertyId: string; roomTypeId: string; roomId: string; bedIds: string[] }> {
  const { propertyId } = await createProperty(
    org.ownerCtx,
    { name: `Alloc ${code}`, code, address: "1 Test Road", mode: "pg", ...extra },
    deps,
  );
  const { roomTypeId } = await upsertRoomType(
    org.ownerCtx,
    { propertyId, name: "Dorm", capacity: bedCount },
    roomDeps,
  );
  const room = await createRoom(
    org.ownerCtx,
    { propertyId, number: `R${next()}`, roomTypeId },
    roomDeps,
  );
  return { propertyId, roomTypeId, roomId: room.roomId, bedIds: room.bedIds };
}

/** More beds in a new room of the same property. */
export async function moreBeds(
  org: Org,
  property: { propertyId: string; roomTypeId: string },
): Promise<string[]> {
  const room = await createRoom(
    org.ownerCtx,
    { propertyId: property.propertyId, number: `R${next()}`, roomTypeId: property.roomTypeId },
    roomDeps,
  );
  return room.bedIds;
}

export async function newResident(org: Org, name = "Resident"): Promise<string> {
  const { residentId } = await createResident(
    org.ownerCtx,
    { fullName: `${name} ${next()}`, phone: String(9_100_000_000 + next()) },
    { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
  );
  return residentId;
}

export type StayRow = {
  id: string;
  resident_id: string;
  bed_id: string;
  kind: string;
  status: string;
  period: string;
  hold_expires_at: Date | null;
  monthly_rate_paise: string | null;
  deposit_paise: string | null;
  billing_cycle: string | null;
  billing_start: string | null;
  checked_in_at: Date | null;
  rules_ack_at: Date | null;
  keys_issued: boolean | null;
  backdated: boolean;
  previous_stay_id: string | null;
  from_hold_id: string | null;
  transfer_reason: string | null;
  cancel_reason: string | null;
  idempotency_key: string | null;
};

/** Every stay row of a resident, oldest first, as stored. */
export async function staysOfResident(org: Org, residentId: string): Promise<StayRow[]> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<StayRow>(
          sql`select id, resident_id, bed_id, kind, status, period::text as period,
                     hold_expires_at, monthly_rate_paise::text, deposit_paise::text,
                     billing_cycle, billing_start::text, checked_in_at, rules_ack_at,
                     keys_issued, backdated, previous_stay_id, from_hold_id, transfer_reason,
                     cancel_reason, idempotency_key
                from stays where resident_id = ${residentId} order by created_at, id`,
        )
      ).rows,
    database,
  );
}

/** Every stay row of a bed, oldest first. */
export async function staysOfBed(org: Org, bedId: string): Promise<StayRow[]> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<StayRow>(
          sql`select id, resident_id, bed_id, kind, status, period::text as period,
                     hold_expires_at, monthly_rate_paise::text, deposit_paise::text,
                     billing_cycle, billing_start::text, checked_in_at, rules_ack_at,
                     keys_issued, backdated, previous_stay_id, from_hold_id, transfer_reason,
                     cancel_reason, idempotency_key
                from stays where bed_id = ${bedId} order by created_at, id`,
        )
      ).rows,
    database,
  );
}

export type AuditRow = {
  action: string;
  entity_id: string;
  actor_role: string | null;
  property_id: string | null;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

/** The audit rows of `action` in an organisation, oldest first, optionally for one entity. */
export async function auditRows(org: Org, action: string, entityId?: string): Promise<AuditRow[]> {
  return withTenant(
    org.ownerCtx,
    async (tx) =>
      (
        await tx.execute<AuditRow>(
          sql`select action, entity_id, actor_role, property_id, reason, before, after
                from audit_log
               where action = ${action}
                 and (${entityId ?? null}::text is null or entity_id = ${entityId ?? null})
               order by id`,
        )
      ).rows,
    database,
  );
}

/**
 * A resident with a portal login: the person, an account in the organisation (a `resident`
 * membership) linked to them, and the context the portal builds for it.
 */
export async function newPortalResident(
  org: Org,
  name = "Portal",
): Promise<{
  residentId: string;
  userId: string;
  ctx: AuthzCtx;
}> {
  const residentId = await newResident(org, name);
  const userId = `portal-${run}-${next()}`;
  await database
    .insert(schema.user)
    .values({ id: userId, name: userId, email: `${userId}@alloc.example`, emailVerified: true });
  await withTenant(
    { orgId: org.orgId },
    async (tx) => {
      await tx
        .insert(schema.memberships)
        .values({ orgId: org.orgId, userId, role: "resident", allProperties: false });
      await tx.execute(sql`update residents set user_id = ${userId} where id = ${residentId}`);
    },
    database,
  );
  const result = await resolvePortalCtx(database, {
    sessionId: `s-${userId}`,
    userId,
    name: userId,
    email: `${userId}@alloc.example`,
    emailVerified: true,
    twoFactorEnabled: false,
    activeMembershipId: null,
  });
  if (result.status !== "ok") throw new Error(`no portal ctx for ${userId}`);
  return { residentId, userId, ctx: result.ctx };
}
