import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { propertyDate } from "@/lib/dates";
import { systemClock, type Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { beds, properties, residents, roomTypes, rooms, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { DEMO_PROPERTY_CODE } from "../residents/demo";

/*
 * Demo stays for the demo organisation (spec allocation-and-check-in AC18): on DEMO-1 one live
 * hold, two expected arrivals and four checked-in stays (the demo resident's, reached by a
 * transfer), so the board shows every state and the demo resident's portal shows their bed.
 * Direct inserts under `withTenant`, as app_rw under RLS, in one transaction, like
 * `seedDemoResidents`: no per-row audit (the run is recorded once by `demo.seeded`).
 * Idempotent: a property that already has stays is left alone.
 */

export interface DemoStaysSite {
  orgId: string;
}

export interface DemoStaysResult {
  staysCreated: number;
}

const DAY = 86_400_000;
/** `[start,)`, as `openPeriod` writes it (not imported: the seed script keeps its imports light). */
const openPeriod = (start: string) => `[${start},)`;
/** Seeded residents (spec residents, `seedDemoResidents`) by phone. */
const PHONE = {
  diya: "+919876500002",
  kabir: "+919876500003",
  meera: "+919876500004",
  rohan: "+919876500005",
  sana: "+919876500006",
  ananya: "+919876500008",
} as const;
const RATE_RUPEES: Record<string, { monthly: number; deposit: number }> = {
  Single: { monthly: 12000, deposit: 24000 },
  Double: { monthly: 8000, deposit: 16000 },
  Triple: { monthly: 6000, deposit: 12000 },
};

export async function seedDemoStays(
  database: Database,
  site: DemoStaysSite,
  clock: Clock = systemClock,
): Promise<DemoStaysResult> {
  const orgId = site.orgId;
  return withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id, timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      if (!property) return { staysCreated: 0 };
      const [any] = await tx
        .select({ id: stays.id })
        .from(stays)
        .where(eq(stays.propertyId, property.id))
        .limit(1);
      if (any) return { staysCreated: 0 };

      const now = clock.now();
      const day = (offset: number) =>
        propertyDate(new Date(now.getTime() + offset * DAY), property.timezone);

      const people = await tx
        .select({ id: residents.id, phone: residents.phoneE164 })
        .from(residents)
        .where(and(eq(residents.orgId, orgId), inArray(residents.phoneE164, Object.values(PHONE))));
      const residentOf = (phone: string) => people.find((p) => p.phone === phone)?.id;

      const free = await tx
        .select({ id: beds.id, roomType: roomTypes.name })
        .from(beds)
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .where(and(eq(beds.propertyId, property.id), eq(beds.condition, "ready")))
        .orderBy(asc(beds.code));
      let nextBed = 0;
      const takeBed = () => free[nextBed++];

      const terms = (roomType: string) => {
        const rate = RATE_RUPEES[roomType] ?? RATE_RUPEES.Double!;
        return {
          monthlyRatePaise: rate.monthly * 100,
          depositPaise: rate.deposit * 100,
          billingCycle: "monthly" as const,
        };
      };
      const base = { orgId, propertyId: property.id, kind: "stay" as const };
      const checkedIn = (arrival: string) => ({
        billingStart: arrival,
        checkedInAt: new Date(`${arrival}T08:00:00Z`),
        rulesAckAt: new Date(`${arrival}T08:00:00Z`),
        keysIssued: true,
      });

      let created = 0;
      const lived: string[] = [];

      // The demo resident: moved in two months ago, transferred two weeks ago (rate unchanged).
      const ananya = residentOf(PHONE.ananya);
      const oldBed = takeBed();
      const newBed = takeBed();
      if (ananya && oldBed && newBed) {
        const moved = day(-60);
        const transferred = day(-14);
        const [old] = await tx
          .insert(stays)
          .values({
            ...base,
            residentId: ananya,
            bedId: oldBed.id,
            status: "ended",
            period: `[${moved},${transferred})`,
            ...terms(oldBed.roomType),
            ...checkedIn(moved),
            backdated: true,
            transferReason: "Wanted a quieter room",
          })
          .returning({ id: stays.id });
        await tx.insert(stays).values({
          ...base,
          residentId: ananya,
          bedId: newBed.id,
          status: "active",
          period: openPeriod(transferred),
          ...terms(newBed.roomType),
          ...checkedIn(transferred),
          previousStayId: old!.id,
          transferReason: "Wanted a quieter room",
        });
        await tx.update(beds).set({ condition: "cleaning" }).where(eq(beds.id, oldBed.id));
        created += 2;
        lived.push(ananya);
      }

      // Two more residents living in their beds.
      for (const [phone, ago] of [
        [PHONE.rohan, -45],
        [PHONE.meera, -10],
      ] as const) {
        const id = residentOf(phone);
        const bed = takeBed();
        if (!id || !bed) continue;
        const arrival = day(ago);
        await tx.insert(stays).values({
          ...base,
          residentId: id,
          bedId: bed.id,
          status: "active",
          period: openPeriod(arrival),
          ...terms(bed.roomType),
          ...checkedIn(arrival),
        });
        created += 1;
        lived.push(id);
      }

      // Two expected arrivals (reserved, not occupied).
      for (const [phone, ahead] of [
        [PHONE.diya, 3],
        [PHONE.kabir, 7],
      ] as const) {
        const id = residentOf(phone);
        const bed = takeBed();
        if (!id || !bed) continue;
        await tx.insert(stays).values({
          ...base,
          residentId: id,
          bedId: bed.id,
          status: "active",
          period: openPeriod(day(ahead)),
          ...terms(bed.roomType),
        });
        created += 1;
      }

      // One live hold (30 days: it stays on the board for any visitor).
      const sana = residentOf(PHONE.sana);
      const held = takeBed();
      if (sana && held) {
        await tx.insert(stays).values({
          orgId,
          propertyId: property.id,
          residentId: sana,
          bedId: held.id,
          kind: "hold",
          status: "active",
          period: openPeriod(day(0)),
          holdExpiresAt: new Date(now.getTime() + 30 * DAY),
        });
        created += 1;
      }

      if (lived.length > 0) {
        await tx
          .update(residents)
          .set({ status: "active", preferredPropertyId: property.id })
          .where(inArray(residents.id, lived));
      }
      return { staysCreated: created };
    },
    database,
  );
}
