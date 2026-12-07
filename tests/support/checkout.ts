import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { assignBed, checkIn, holdBed } from "@/server/allocation";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import {
  allocDeps,
  moreBeds,
  newBigOrg,
  newPortalResident,
  newProperty,
  newResident,
} from "./allocation";
import { database, type Org } from "./inventory";

/**
 * Setup shared by the checkout tests (checkout-and-settlement): a property with a room of beds,
 * residents checked in (with or without a portal login), and straight reads of the notice rows.
 */
export { newBigOrg, newProperty, newResident, newPortalResident };

export const key = () => randomUUID();

/** A clock on an instant: `2027-01-10T04:30:00Z` is 10:00 on 10 Jan in Asia/Kolkata. */
export function clockAt(instant: string): FakeClock {
  return fakeClock(instant);
}

export const MOVED_IN = "2026-11-20";

export interface Site {
  org: Org;
  propertyId: string;
  bedIds: string[];
  used: number;
}

export async function checkoutSite(label: string): Promise<Site> {
  const org = await newBigOrg(label);
  const property = await newProperty(org, "CHK-1", 20);
  const more = await moreBeds(org, property);
  return {
    org,
    propertyId: property.propertyId,
    bedIds: [...property.bedIds, ...more],
    used: 0,
  };
}

export interface CheckedIn {
  residentId: string;
  stayId: string;
  bedId: string;
  /** Set for a resident with a portal login. */
  portal?: AuthzCtx;
}

/** A resident checked in on the next free bed (arrival `MOVED_IN`, by the owner). */
export async function checkedInResident(
  site: Site,
  options: {
    portal?: boolean;
    name?: string;
    arrival?: string;
    ratePaise?: number;
    depositPaise?: number;
  } = {},
): Promise<CheckedIn> {
  let residentId: string;
  let portal: AuthzCtx | undefined;
  if (options.portal) {
    const made = await newPortalResident(site.org, options.name);
    residentId = made.residentId;
    portal = made.ctx;
  } else {
    residentId = await newResident(site.org, options.name);
  }
  const bedId = site.bedIds[site.used++]!;
  const { stayId } = await assignBed(
    site.org.ownerCtx,
    {
      residentId,
      bedId,
      startDate: "2026-12-07",
      monthlyRatePaise: options.ratePaise ?? 900_000,
      depositPaise: options.depositPaise ?? 1_000_000,
      billingCycle: "monthly",
      idempotencyKey: key(),
    },
    allocDeps(),
  );
  await checkIn(
    site.org.ownerCtx,
    {
      stayId,
      rulesAck: true,
      keysIssued: true,
      arrivalDate: options.arrival ?? MOVED_IN,
      idempotencyKey: key(),
    },
    allocDeps(),
  );
  return { residentId, stayId, bedId, ...(portal ? { portal } : {}) };
}

export type NoticeRow = {
  id: string;
  stay_id: string;
  resident_id: string;
  submitted_at: string;
  submitted_by: string;
  submitted_role: string;
  intended_exit_date: string | null;
  computed_exit_date: string;
  reason: string | null;
  original: Record<string, unknown>;
  status: string;
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  withdrawal_reason: string | null;
};

/** Every notice of a stay, oldest first, as stored. */
export async function noticesOfStay(org: Org, stayId: string): Promise<NoticeRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<NoticeRow>(
          sql`select id, stay_id, resident_id, submitted_at, submitted_by, submitted_role,
                     intended_exit_date::text, computed_exit_date::text, reason, original, status,
                     withdrawn_at, withdrawn_by, withdrawal_reason
                from notices where stay_id = ${stayId} order by submitted_at, id`,
        )
      ).rows,
    database,
  );
}

export async function residentStatus(org: Org, residentId: string): Promise<string> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ status: string }>(
          sql`select status from residents where id = ${residentId}`,
        )
      ).rows[0]!.status,
    database,
  );
}

/** A resident with an expected arrival (assigned, not checked in) on the next free bed. */
export async function expectedArrival(site: Site): Promise<{ residentId: string; stayId: string }> {
  const residentId = await newResident(site.org);
  const bedId = site.bedIds[site.used++]!;
  const { stayId } = await assignBed(
    site.org.ownerCtx,
    {
      residentId,
      bedId,
      startDate: "2026-12-07",
      monthlyRatePaise: 900_000,
      depositPaise: 0,
      billingCycle: "monthly",
      idempotencyKey: key(),
    },
    allocDeps(),
  );
  return { residentId, stayId };
}

/** A resident holding the next free bed (a hold, not a stay). */
export async function holding(site: Site): Promise<{ residentId: string; stayId: string }> {
  const residentId = await newResident(site.org);
  const bedId = site.bedIds[site.used++]!;
  const { stayId } = await holdBed(
    site.org.ownerCtx,
    { residentId, bedId, startDate: "2026-12-07" },
    allocDeps(),
  );
  return { residentId, stayId };
}
