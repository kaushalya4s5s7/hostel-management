import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  transferResident,
} from "@/server/allocation";
import type { Ctx } from "@/server/identity/ctx";
import { inviteStaff } from "@/server/identity/invitations";
import { changeMemberRole, revokeMember } from "@/server/identity/members";
import { setBedCondition } from "@/server/inventory/conditions";
import { archiveProperty, createProperty, updateProperty } from "@/server/inventory/properties";
import {
  addBeds,
  archiveBed,
  createRoom,
  setRateCard,
  upsertRoomType,
} from "@/server/inventory/rooms";
import { upsertBlock, upsertFloor } from "@/server/inventory/structure";
import { confirmUpload, requestUpload } from "@/server/residents/documents";
import { inviteResident } from "@/server/residents/invite";
import { createResident, updateResident } from "@/server/residents/residents";
import { setVerificationStatus } from "@/server/residents/verification";
import { database, deps, newOrg, newStaff, roomDeps, type Org } from "./inventory";

/**
 * The write actions of the merged code base, shared by the read-only sweep
 * (`tests/db/read-only.test.ts`) and the closed-organisation sweep (`tests/db/closure.test.ts`):
 * each must be refused with ORG_READ_ONLY and change no row once the organisation can't write.
 */
export const residentDeps = {
  database,
  storage: createLocalStorage({ dir: tmpdir(), secret: "test-only-secret-0123456789abcdef-lapse" }),
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: 1000 },
};
export const writeBase = { name: "Lapse House", address: "1 Test Road", mode: "pg" as const };

export interface WriteFixtures {
  org: Org;
  propertyId: string;
  roomTypeId: string;
  roomId: string;
  bedId: string;
  wardenMembershipId: string;
  residentId: string;
  stayId: string;
  spareBeds: string[];
}

async function bedsOf(org: Org): Promise<string[]> {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (await tx.execute<{ id: string }>(sql`select id from beds order by code`)).rows.map(
        (row) => row.id,
      ),
    database,
  );
}

/** An organisation with a property, a room of beds, a warden, a resident and an expected arrival. */
export async function seedWriteFixtures(label: string): Promise<WriteFixtures> {
  const org = await newOrg(label);
  const base = writeBase;
  const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "LP-1" }, deps);
  const { roomTypeId } = await upsertRoomType(
    org.ownerCtx,
    { propertyId, name: "Dorm", capacity: 4 },
    roomDeps,
  );
  const { roomId } = (await createRoom(
    org.ownerCtx,
    { propertyId, number: "1", roomTypeId },
    roomDeps,
  )) as unknown as { roomId: string };
  const beds = await bedsOf(org);
  const bedId = beds[0]!;
  const wardenMembershipId = (await newStaff(org, "warden")).membershipId;
  const { residentId } = await createResident(
    org.ownerCtx,
    { fullName: "Lapse Resident", phone: "9876500001", email: "lapse.resident@example.com" },
    residentDeps,
  );
  const spareBeds = beds.slice(1);
  const { stayId } = await assignBed(
    org.ownerCtx,
    {
      residentId,
      bedId,
      startDate: "2099-01-01",
      monthlyRatePaise: 1000,
      depositPaise: 1000,
      billingCycle: "monthly",
      idempotencyKey: `lapse-key-${label}-0001`,
    },
    deps,
  );
  return {
    org,
    propertyId,
    roomTypeId,
    roomId,
    bedId,
    wardenMembershipId,
    residentId,
    stayId,
    spareBeds,
  };
}

/** Every write action, called as `ctx`, keyed by its name. */
export function writeActions(ctx: Ctx, f: WriteFixtures): Record<string, () => Promise<unknown>> {
  const {
    propertyId,
    roomTypeId,
    roomId,
    bedId,
    wardenMembershipId,
    residentId,
    stayId,
    spareBeds,
  } = f;
  const base = writeBase;
  return {
    createProperty: () => createProperty(ctx, { ...base, code: "LP-2" }, deps),
    updateProperty: () =>
      updateProperty(ctx, { ...base, code: "LP-1", propertyId, name: "Nope" }, deps),
    archiveProperty: () => archiveProperty(ctx, { propertyId, reason: "Closing" }, deps),
    upsertRoomType: () =>
      upsertRoomType(ctx, { propertyId, name: "Single", capacity: 1 }, roomDeps),
    setRateCard: () =>
      setRateCard(
        ctx,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 5000,
          depositRupees: 5000,
          effectiveFrom: "2030-01-01",
        },
        deps,
      ),
    createRoom: () => createRoom(ctx, { propertyId, number: "2", roomTypeId }, roomDeps),
    addBeds: () => addBeds(ctx, { propertyId, roomId, bedCodes: ["Z-1"] }, roomDeps),
    archiveBed: () => archiveBed(ctx, { bedId, reason: "Broken" }, deps),
    upsertBlock: () => upsertBlock(ctx, { propertyId, name: "Block A" }, deps),
    upsertFloor: () => upsertFloor(ctx, { propertyId, label: "Ground", level: 0 }, deps),
    setBedCondition: () =>
      setBedCondition(ctx, { bedId, condition: "blocked", reason: "Test" }, deps),
    inviteStaff: () => inviteStaff(ctx, { email: "late@lapse.example", role: "warden" }, {}),
    changeMemberRole: () =>
      changeMemberRole(ctx, { membershipId: wardenMembershipId, role: "accountant" }, {}),
    createResident: () =>
      createResident(ctx, { fullName: "New Person", phone: "9876500002" }, residentDeps),
    confirmDuplicate: () =>
      createResident(
        ctx,
        { fullName: "Lapse Resident", phone: "9876500001", confirmDuplicate: true },
        residentDeps,
      ),
    updateResident: () =>
      updateResident(ctx, { residentId, fullName: "Renamed", phone: "9876500001" }, residentDeps),
    requestUpload: () =>
      requestUpload(
        ctx,
        { residentId, kind: "photo", fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
        residentDeps,
      ),
    confirmUpload: () =>
      confirmUpload(ctx, { documentId: "00000000-0000-4000-8000-000000000000" }, residentDeps),
    setVerificationStatus: () =>
      setVerificationStatus(ctx, { residentId, status: "verified" }, residentDeps),
    inviteResident: () => inviteResident(ctx, { residentId }, residentDeps),
    revokeMember: () => revokeMember(ctx, { membershipId: wardenMembershipId, reason: "Left" }, {}),
    // feature 4 (allocation)
    holdBed: () =>
      holdBed(ctx, { residentId, bedId: spareBeds[0]!, startDate: "2099-01-01" }, deps),
    assignBed: () =>
      assignBed(
        ctx,
        {
          residentId,
          bedId: spareBeds[1]!,
          startDate: "2099-01-01",
          monthlyRatePaise: 1000,
          depositPaise: 1000,
          billingCycle: "monthly",
          idempotencyKey: "lapse-key-0002",
        },
        deps,
      ),
    cancelAllocation: () => cancelAllocation(ctx, { stayId, reason: "Late" }, deps),
    checkIn: () =>
      checkIn(
        ctx,
        { stayId, rulesAck: true, keysIssued: true, idempotencyKey: "lapse-key-0003" },
        deps,
      ),
    transferResident: () =>
      transferResident(
        ctx,
        { stayId, toBedId: spareBeds[2]!, reason: "Late", idempotencyKey: "lapse-key-0004" },
        deps,
      ),
  };
}
