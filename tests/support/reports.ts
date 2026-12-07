import { eq } from "drizzle-orm";
import { fakeClock } from "@/server/adapters/clock";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty, createProperty } from "@/server/inventory/properties";
import { createRoom, upsertRoomType } from "@/server/inventory/rooms";
import { moreBeds, newBigOrg, newProperty, newResident } from "./allocation";
import { placeStay } from "./billing";
import { database, deps, next, roomDeps, setSubscription, type Org } from "./inventory";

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
  return { database, clock };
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
