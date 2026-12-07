import "server-only";
import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import { normalizeName } from "@/lib/residents";
import type { Database } from "../db/client";
import {
  beds,
  blocks,
  invitations,
  properties,
  rateCards,
  residents,
  roomTypes,
  rooms,
  stays,
} from "../db/schema";
import { withTenant } from "../db/tenant";
import { newInvitationToken } from "../identity/invitation-token";

/*
 * Demo data for the demo organisation (spec residents "Demo", AC11): one property with 2 blocks,
 * 3 room types with rates, 12 rooms and 30 beds in mixed conditions, and 8 residents in mixed
 * onboarding and verification states, without documents. Direct inserts under `withTenant`, as
 * app_rw under RLS (no bypass), in one transaction: a seed has to reach states (a resident
 * mid-wizard, a rejected ID) no single action does, and the run is recorded once, by the
 * `demo.seeded` audit row of `seedDemo`. Idempotent: what exists is left alone, so a second run
 * changes nothing.
 */

export const DEMO_PROPERTY_CODE = "DEMO-1";

export interface DemoResidentsSite {
  orgId: string;
  /** The demo resident account, linked to one of the residents. */
  residentUserId: string;
  /** The demo resident account's email (the linked resident has the same address). */
  residentEmail: string;
  emailDomain: string;
}

export interface DemoResidentsResult {
  propertyCreated: boolean;
  residentsCreated: number;
}

// 1 single + 4 doubles + 7 triples = 12 rooms and 30 beds.
const ROOM_TYPES = [
  { name: "Single", capacity: 1, monthlyRupees: 12000, depositRupees: 24000, amenities: ["AC"] },
  { name: "Double", capacity: 2, monthlyRupees: 8000, depositRupees: 16000, amenities: ["Fan"] },
  { name: "Triple", capacity: 3, monthlyRupees: 6000, depositRupees: 12000, amenities: ["Fan"] },
] as const;
const ROOMS: { number: string; type: 0 | 1 | 2; block: 0 | 1 }[] = [
  { number: "A101", type: 0, block: 0 },
  ...["A102", "A103", "A104", "A105"].map((number) => ({
    number,
    type: 1 as const,
    block: 0 as const,
  })),
  ...["B201", "B202", "B203", "B204", "B205", "B206", "B207"].map((number) => ({
    number,
    type: 2 as const,
    block: 1 as const,
  })),
];
/** Beds (by position among the 30) that are not simply ready. */
const CONDITIONS = new Map<number, "cleaning" | "maintenance" | "blocked">([
  [3, "cleaning"],
  [7, "maintenance"],
  [11, "blocked"],
  [20, "cleaning"],
  [25, "maintenance"],
]);

type Step = "not_invited" | "invited" | "in_progress" | "submitted" | "verified" | "rejected";
const PEOPLE: {
  name: string;
  phone: string;
  email: string | null;
  step: Step;
  linked?: boolean;
}[] = [
  { name: "Aarav Sharma", phone: "+919876500001", email: "aarav", step: "not_invited" },
  { name: "Diya Patel", phone: "+919876500002", email: "diya", step: "invited" },
  { name: "Kabir Singh", phone: "+919876500003", email: "kabir", step: "in_progress" },
  { name: "Meera Iyer", phone: "+919876500004", email: "meera", step: "submitted" },
  { name: "Rohan Das", phone: "+919876500005", email: "rohan", step: "verified" },
  { name: "Sana Khan", phone: "+919876500006", email: "sana", step: "rejected" },
  { name: "Vikram Rao", phone: "+919876500007", email: null, step: "not_invited" },
  { name: "Ananya Nair", phone: "+919876500008", email: "", step: "in_progress", linked: true },
];

export async function seedDemoResidents(
  database: Database,
  site: DemoResidentsSite,
): Promise<DemoResidentsResult> {
  const orgId = site.orgId;
  return withTenant(
    { orgId },
    async (tx) => {
      const [existing] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      let propertyId = existing?.id;
      if (!propertyId) {
        const [property] = await tx
          .insert(properties)
          .values({
            orgId,
            code: DEMO_PROPERTY_CODE,
            name: "Demo Residency",
            address: "12 Lake View Road, Pune",
            mode: "pg",
          })
          .returning({ id: properties.id });
        propertyId = property!.id;
        const blockRows = await tx
          .insert(blocks)
          .values([
            { orgId, propertyId, name: "Block A" },
            { orgId, propertyId, name: "Block B" },
          ])
          .returning({ id: blocks.id, name: blocks.name });
        const blockId = (name: string) => blockRows.find((row) => row.name === name)!.id;
        const typeIds: string[] = [];
        for (const type of ROOM_TYPES) {
          const [row] = await tx
            .insert(roomTypes)
            .values({
              orgId,
              propertyId,
              name: type.name,
              capacity: type.capacity,
              amenities: [...type.amenities],
            })
            .returning({ id: roomTypes.id });
          await tx.insert(rateCards).values({
            orgId,
            roomTypeId: row!.id,
            monthlyPaise: type.monthlyRupees * 100,
            depositPaise: type.depositRupees * 100,
            effectiveFrom: "2026-01-01",
          });
          typeIds.push(row!.id);
        }
        let bedIndex = 0;
        for (const room of ROOMS) {
          const [row] = await tx
            .insert(rooms)
            .values({
              orgId,
              propertyId,
              number: room.number,
              roomTypeId: typeIds[room.type]!,
              blockId: blockId(room.block === 0 ? "Block A" : "Block B"),
            })
            .returning({ id: rooms.id });
          for (let n = 0; n < ROOM_TYPES[room.type].capacity; n += 1) {
            await tx.insert(beds).values({
              orgId,
              propertyId,
              roomId: row!.id,
              code: `${room.number}-${String.fromCharCode(65 + n)}`,
              condition: CONDITIONS.get(bedIndex) ?? "ready",
            });
            bedIndex += 1;
          }
        }
      }

      const present = await tx
        .select({ phone: residents.phoneE164 })
        .from(residents)
        .where(eq(residents.orgId, orgId));
      const have = new Set(present.map((row) => row.phone));
      let residentsCreated = 0;
      for (const person of PEOPLE) {
        if (have.has(person.phone)) continue;
        const email = person.linked
          ? site.residentEmail
          : person.email === null
            ? null
            : `${person.email}@${site.emailDomain}`;
        const submitted = ["submitted", "verified", "rejected"].includes(person.step);
        const [row] = await tx
          .insert(residents)
          .values({
            orgId,
            userId: person.linked ? site.residentUserId : null,
            fullName: person.name,
            nameNormalized: normalizeName(person.name),
            email,
            phoneE164: person.phone,
            emergencyName: "Family contact",
            emergencyPhoneE164: "+919800000000",
            emergencyRelation: "Parent",
            preferredPropertyId: person.email === null ? null : propertyId,
            onboardingStatus: submitted
              ? "submitted"
              : person.step === "not_invited"
                ? "not_invited"
                : person.step === "invited"
                  ? "invited"
                  : "in_progress",
            onboardingStep: submitted ? 3 : person.step === "in_progress" ? 1 : 0,
            rulesAckAt: submitted ? new Date() : null,
            verificationStatus:
              person.step === "verified"
                ? "verified"
                : person.step === "rejected"
                  ? "rejected"
                  : "pending",
            verificationReason:
              person.step === "rejected" ? "The ID photo is too blurred to read." : null,
          })
          .returning({ id: residents.id });
        residentsCreated += 1;
        if (person.step === "invited" && email) {
          // A pending invitation (never mailed): the staff page shows "invited", and re-sending works.
          await tx.insert(invitations).values({
            orgId,
            email,
            role: "resident",
            allProperties: true,
            residentId: row!.id,
            tokenHash: newInvitationToken(orgId).tokenHash,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          });
        }
      }
      return { propertyCreated: !existing, residentsCreated };
    },
    database,
  );
}

/**
 * Demo data for the resident portal (resident-portal-06, AC18): office contacts on the demo
 * property and one former resident (checked out, last stay ended inside the retention window).
 * Idempotent: contacts are set only while empty; the former resident is found by phone.
 */
export async function seedDemoPortal(
  database: Database,
  site: { orgId: string },
  now: Date = new Date(),
): Promise<{ formerCreated: number }> {
  return withTenant(
    { orgId: site.orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id, timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.orgId, site.orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      if (!property) return { formerCreated: 0 };
      await tx
        .update(properties)
        .set({
          officePhone: "+919800000001",
          emergencyPhone: "+919800000002",
          officeEmail: "office@demo-hostels.example",
          officeHours: "Mon to Sat, 9am to 6pm",
        })
        .where(and(eq(properties.id, property.id), sql`${properties.officePhone} is null`));
      const phone = "+919876500099";
      const [have] = await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.orgId, site.orgId), eq(residents.phoneE164, phone)));
      if (have) return { formerCreated: 0 };
      const used = await tx.select({ id: stays.bedId }).from(stays);
      const [bed] = await tx
        .select({ id: beds.id, roomType: roomTypes.name })
        .from(beds)
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .where(
          and(
            eq(beds.propertyId, property.id),
            eq(beds.condition, "ready"),
            used.length > 0
              ? notInArray(
                  beds.id,
                  used.map((u) => u.id),
                )
              : undefined,
          ),
        )
        .orderBy(asc(beds.code))
        .limit(1);
      const [row] = await tx
        .insert(residents)
        .values({
          orgId: site.orgId,
          fullName: "Former Demo Resident",
          nameNormalized: normalizeName("Former Demo Resident"),
          phoneE164: phone,
          emergencyName: "Family contact",
          emergencyPhoneE164: "+919800000000",
          emergencyRelation: "Parent",
          status: "checked_out",
          onboardingStatus: "submitted",
          onboardingStep: 3,
          verificationStatus: "verified",
        })
        .returning({ id: residents.id });
      if (!bed || !row) return { formerCreated: row ? 1 : 0 };
      const day = (offset: number) =>
        new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
      const start = day(-90);
      const end = day(-10);
      await tx.insert(stays).values({
        orgId: site.orgId,
        propertyId: property.id,
        kind: "stay",
        residentId: row.id,
        bedId: bed.id,
        status: "ended",
        period: `[${start},${end})`,
        monthlyRatePaise: 800_000,
        depositPaise: 1_600_000,
        billingCycle: "monthly",
        billingStart: start,
        checkedInAt: new Date(`${start}T08:00:00Z`),
        rulesAckAt: new Date(`${start}T08:00:00Z`),
        keysIssued: true,
        backdated: true,
      });
      return { formerCreated: 1 };
    },
    database,
  );
}
