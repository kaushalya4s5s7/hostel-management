import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { changeMemberRole, revokeMember } from "@/server/identity/members";
import { inviteStaff } from "@/server/identity/invitations";
import { createLocalStorage } from "@/server/files/local";
import { confirmUpload, requestUpload } from "@/server/residents/documents";
import { inviteResident } from "@/server/residents/invite";
import { createResident, updateResident } from "@/server/residents/residents";
// feature 4 (allocation)
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  transferResident,
} from "@/server/allocation";
// --- end feature 4 (allocation) ---
import { setVerificationStatus } from "@/server/residents/verification";
import { setBedCondition } from "@/server/inventory/conditions";
import {
  archiveProperty,
  createProperty,
  getProperty,
  listProperties,
  updateProperty,
} from "@/server/inventory/properties";
import {
  addBeds,
  archiveBed,
  createRoom,
  setRateCard,
  upsertRoomType,
} from "@/server/inventory/rooms";
import { upsertBlock, upsertFloor } from "@/server/inventory/structure";
import {
  codeOf,
  ctxOf,
  database,
  deps,
  newOrg,
  newStaff,
  pool,
  roomDeps,
  setSubscription,
  type Org,
} from "../support/inventory";

/**
 * Read-only mode against the real database (subscriptions-and-support-03, AC5): once the grace
 * period is over, every write action of the merged code base is refused with ORG_READ_ONLY and
 * changes no row, while reads still work; during grace nothing is refused.
 */
afterAll(() => pool.end());

const DAY = 86_400_000;
const residentDeps = {
  database,
  storage: createLocalStorage({ dir: tmpdir(), secret: "test-only-secret-0123456789abcdef-lapse" }),
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: 1000 },
};
const base = { name: "Lapse House", address: "1 Test Road", mode: "pg" as const };

async function counts(org: Org) {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (
        await tx.execute<Record<string, number>>(sql`select
          (select count(*)::int from properties) as properties,
          (select count(*)::int from rooms) as rooms,
          (select count(*)::int from beds) as beds,
          (select count(*)::int from blocks) as blocks,
          (select count(*)::int from floors) as floors,
          (select count(*)::int from room_types) as room_types,
          (select count(*)::int from rate_cards) as rate_cards,
          (select count(*)::int from invitations) as invitations,
          (select count(*)::int from residents) as residents,
          (select count(*)::int from documents) as documents,
          (select count(*)::int from stays) as stays,
          (select count(*)::int from audit_log) as audit`)
      ).rows[0]!,
    database,
  );
}

describe("a read-only organisation (AC5)", () => {
  let org: Org;
  let propertyId: string;
  let roomTypeId: string;
  let roomId: string;
  let bedId: string;
  let wardenMembershipId: string;
  let residentId: string;
  // feature 4 (allocation)
  let stayId: string;
  let spareBeds: string[];

  beforeAll(async () => {
    org = await newOrg("lapse");
    ({ propertyId } = await createProperty(org.ownerCtx, { ...base, code: "LP-1" }, deps));
    ({ roomTypeId } = await upsertRoomType(
      org.ownerCtx,
      { propertyId, name: "Dorm", capacity: 4 },
      roomDeps,
    ));
    ({ roomId } = (await createRoom(
      org.ownerCtx,
      { propertyId, number: "1", roomTypeId },
      roomDeps,
    )) as unknown as { roomId: string });
    const room = await listBeds();
    bedId = room[0]!;
    wardenMembershipId = (await newStaff(org, "warden")).membershipId;
    ({ residentId } = await createResident(
      org.ownerCtx,
      { fullName: "Lapse Resident", phone: "9876500001", email: "lapse.resident@example.com" },
      residentDeps,
    ));
    // feature 4 (allocation): an expected arrival and spare beds, made while writes still work
    spareBeds = (await listBeds()).slice(1);
    ({ stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId,
        bedId: bedId,
        startDate: "2099-01-01",
        monthlyRatePaise: 1000,
        depositPaise: 1000,
        billingCycle: "monthly",
        idempotencyKey: "lapse-key-0001",
      },
      deps,
    ));
  });

  async function listBeds(): Promise<string[]> {
    return withTenant(
      { orgId: org.orgId },
      async (tx) =>
        (await tx.execute<{ id: string }>(sql`select id from beds order by code`)).rows.map(
          (row) => row.id,
        ),
      database,
    );
  }

  it("during grace nothing is refused", async () => {
    // AC5
    await setSubscription(org, {
      status: "trialing",
      trialEndsAt: new Date(Date.now() - 3 * DAY),
    });
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(ctx.subscriptionStatus).toBe("grace");
    expect(
      await codeOf(
        updateProperty(ctx, { ...base, code: "LP-1", propertyId, name: "Grace House" }, deps),
      ),
    ).toBe("ok");
  });

  it.each([
    ["stored read_only", { status: "read_only" as const }],
    [
      "a trial past grace",
      { status: "trialing" as const, trialEndsAt: new Date(Date.now() - 10 * DAY) },
    ],
    [
      "a lapsed period",
      { status: "active" as const, currentPeriodEnd: new Date(Date.now() - 10 * DAY) },
    ],
    ["closed", { status: "closed" as const }],
  ])("%s: every write action → ORG_READ_ONLY, no row changes, reads work", async (_, sub) => {
    // AC5
    await setSubscription(org, sub);
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(["read_only", "closed"]).toContain(ctx.subscriptionStatus);
    const before = await counts(org);

    const writes: Record<string, () => Promise<unknown>> = {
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
      revokeMember: () =>
        revokeMember(ctx, { membershipId: wardenMembershipId, reason: "Left" }, {}),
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
    for (const [name, write] of Object.entries(writes)) {
      expect(await codeOf(write()), name).toBe("ORG_READ_ONLY");
    }

    expect(await counts(org)).toEqual(before);
    // Reads still work.
    expect((await listProperties(ctx, {}, deps)).properties.length).toBeGreaterThan(0);
    expect((await getProperty(ctx, { propertyId }, deps)).id).toBe(propertyId);
  });

  it("after a renewal writes work again", async () => {
    // AC5
    await setSubscription(org, {
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 30 * DAY),
    });
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(ctx.subscriptionStatus).toBe("active");
    expect(await codeOf(createProperty(ctx, { ...base, code: "LP-3" }, deps))).toBe("ok");
  });
});
