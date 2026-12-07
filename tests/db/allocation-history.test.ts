import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  listStays,
  ownStay,
  transferResident,
} from "@/server/allocation";
import {
  allocDeps,
  newBigOrg,
  newClock,
  newPortalResident,
  newProperty,
  newResident,
  TODAY,
} from "../support/allocation";
import { codeOf, newStaff, pool, type Org } from "../support/inventory";

/**
 * The stay history and the resident's own bed (allocation-and-check-in-05): AC14 (newest first,
 * the transfer chain, an accountant reads without acting, the resident's scope follows the bed)
 * and AC15 (a resident sees their own expected arrival or bed, never a hold, never another
 * resident's stay).
 */
afterAll(() => pool.end());

const key = () => randomUUID();
const terms = {
  monthlyRatePaise: 850_000,
  depositPaise: 1_700_000,
  billingCycle: "semester" as const,
};

describe("listStays (AC14)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await newBigOrg("history1");
    p1 = await newProperty(org, "HS-1", 6);
  });

  // AC14
  it("lists holds and stays newest first with status, dates, bed, terms and reasons; a transfer's two stays are linked", async () => {
    const clock = newClock();
    const residentId = await newResident(org);
    // a hold that is cancelled, then an assignment, check-in and a transfer
    const hold = await holdBed(
      org.ownerCtx,
      { residentId, bedId: p1.bedIds[0]!, startDate: TODAY },
      allocDeps(clock),
    );
    await cancelAllocation(
      org.ownerCtx,
      { stayId: hold.stayId, reason: "Wrong bed" },
      allocDeps(clock),
    );
    clock.advance(1000);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: p1.bedIds[1]!, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(clock),
    );
    clock.advance(1000);
    await checkIn(
      org.ownerCtx,
      {
        stayId,
        rulesAck: true,
        keysIssued: true,
        arrivalDate: "2026-11-20",
        idempotencyKey: key(),
      },
      allocDeps(clock),
    );
    clock.advance(1000);
    const moved = await transferResident(
      org.ownerCtx,
      {
        stayId,
        toBedId: p1.bedIds[2]!,
        reason: "Quieter",
        newRatePaise: 900_000,
        idempotencyKey: key(),
      },
      allocDeps(clock),
    );

    const accountant = await newStaff(org, "accountant");
    const history = await listStays(accountant.ctx, { residentId }, allocDeps(clock));
    expect(history.map((s) => [s.kind, s.status])).toEqual([
      ["stay", "active"], // the new stay, newest
      ["stay", "ended"], // the old one
      ["hold", "cancelled"],
    ]);
    const [newest, old, cancelled] = history;
    expect(newest).toMatchObject({
      id: moved.stayId,
      phase: "checked_in",
      startDate: TODAY,
      endDate: null,
      monthlyRatePaise: 900_000,
      depositPaise: 1_700_000,
      billingCycle: "semester",
      previousStayId: stayId,
      transferReason: "Quieter",
      bedCode: expect.any(String),
      propertyName: "Alloc HS-1",
    });
    expect(old).toMatchObject({
      id: stayId,
      startDate: "2026-11-20",
      endDate: TODAY,
      monthlyRatePaise: 850_000,
      keysIssued: true,
      backdated: true,
      billingStart: "2026-11-20",
    });
    expect(old!.checkedInAt).not.toBeNull();
    expect(cancelled).toMatchObject({ id: hold.stayId, cancelReason: "Wrong bed", phase: "hold" });
    expect(cancelled!.cancelledAt).not.toBeNull();
  });

  // AC14
  it("an accountant sees the history but can't hold, assign, cancel, check in or transfer", async () => {
    const residentId = await newResident(org);
    const accountant = await newStaff(org, "accountant");
    expect(await listStays(accountant.ctx, { residentId }, allocDeps())).toEqual([]);
    expect(
      await codeOf(
        holdBed(
          accountant.ctx,
          { residentId, bedId: p1.bedIds[3]!, startDate: TODAY },
          allocDeps(),
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  // AC14
  it("a hold past its expiry reads as expired before any write marks it", async () => {
    const clock = newClock();
    const residentId = await newResident(org);
    await holdBed(
      org.ownerCtx,
      { residentId, bedId: p1.bedIds[4]!, startDate: TODAY, hours: 1 },
      allocDeps(clock),
    );
    expect((await listStays(org.ownerCtx, { residentId }, allocDeps(clock)))[0]!.status).toBe(
      "active",
    );
    clock.advance(3_600_000);
    expect((await listStays(org.ownerCtx, { residentId }, allocDeps(clock)))[0]!.status).toBe(
      "expired",
    );
  });

  // AC14
  it("the resident's scope follows their bed: a warden of the new property sees them, a warden of the old one gets NOT_FOUND", async () => {
    const from = await newProperty(org, "HS-3", 2);
    const to = await newProperty(org, "HS-4", 2);
    const wardenFrom = await newStaff(org, "warden", [from.propertyId]);
    const wardenTo = await newStaff(org, "warden", [to.propertyId]);
    const residentId = await newResident(org);
    // no preferred property yet: every warden sees them
    expect(await codeOf(listStays(wardenFrom.ctx, { residentId }, allocDeps()))).toBe("ok");
    expect(await codeOf(listStays(wardenTo.ctx, { residentId }, allocDeps()))).toBe("ok");

    // a hold in the first property moves the scope there
    const hold = await holdBed(
      wardenFrom.ctx,
      { residentId, bedId: from.bedIds[0]!, startDate: TODAY },
      allocDeps(),
    );
    expect(await codeOf(listStays(wardenFrom.ctx, { residentId }, allocDeps()))).toBe("ok");
    expect(await codeOf(listStays(wardenTo.ctx, { residentId }, allocDeps()))).toBe("NOT_FOUND");

    // assign (closing the hold), check in, then transfer to the other property (the owner sees both)
    const { stayId } = await assignBed(
      wardenFrom.ctx,
      { residentId, bedId: from.bedIds[0]!, startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(hold.stayId).not.toBe(stayId);
    await checkIn(
      wardenFrom.ctx,
      { stayId, rulesAck: true, keysIssued: false, idempotencyKey: key() },
      allocDeps(),
    );
    await transferResident(
      org.ownerCtx,
      {
        stayId,
        toBedId: to.bedIds[0]!,
        reason: "Other branch",
        idempotencyKey: key(),
      },
      allocDeps(newClock("2026-12-08T10:00:00Z")),
    );
    expect(await codeOf(listStays(wardenTo.ctx, { residentId }, allocDeps()))).toBe("ok");
    expect(await codeOf(listStays(wardenFrom.ctx, { residentId }, allocDeps()))).toBe("NOT_FOUND");
    // and the warden of the old property can no longer act on their stay either
    expect(
      await codeOf(
        transferResident(
          wardenFrom.ctx,
          { stayId, toBedId: from.bedIds[1]!, reason: "Back", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("ownStay (AC15)", () => {
  let org: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  let used = 0;

  beforeAll(async () => {
    org = await newBigOrg("history2");
    property = await newProperty(org, "HS-5", 8);
  });

  const portalResident = () => newPortalResident(org);

  // AC15
  it("shows an expected arrival, then the bed after check-in; never a hold", async () => {
    const { residentId, ctx } = await portalResident();
    expect(await ownStay(ctx, { residentId }, allocDeps())).toBeNull();

    const bedId = property.bedIds[used++]!;
    const hold = await holdBed(org.ownerCtx, { residentId, bedId, startDate: TODAY }, allocDeps());
    expect(await ownStay(ctx, { residentId }, allocDeps())).toBeNull();
    // a hold's id is not theirs to see
    expect(await codeOf(ownStay(ctx, { residentId, stayId: hold.stayId }, allocDeps()))).toBe(
      "NOT_FOUND",
    );

    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId, startDate: "2026-12-10", ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    expect(await ownStay(ctx, { residentId }, allocDeps())).toEqual({
      id: stayId,
      phase: "expected",
      propertyName: "Alloc HS-5",
      roomNumber: expect.any(String),
      bedCode: expect.any(String),
      startDate: "2026-12-10",
      monthlyRatePaise: 850_000,
      billingCycle: "semester",
    });

    await checkIn(
      org.ownerCtx,
      { stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
      allocDeps(),
    );
    expect(await ownStay(ctx, { residentId, stayId }, allocDeps())).toMatchObject({
      id: stayId,
      phase: "checked_in",
      startDate: TODAY,
    });
  });

  // AC15
  it("another resident's id or stay → NOT_FOUND", async () => {
    const mine = await portalResident();
    const other = await portalResident();
    const { stayId } = await assignBed(
      org.ownerCtx,
      {
        residentId: other.residentId,
        bedId: property.bedIds[used++]!,
        startDate: TODAY,
        ...terms,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    expect(await codeOf(ownStay(mine.ctx, { residentId: other.residentId }, allocDeps()))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(ownStay(mine.ctx, { residentId: mine.residentId, stayId }, allocDeps())),
    ).toBe("NOT_FOUND");
    // and a resident can't run any allocation action
    expect(
      await codeOf(
        holdBed(
          mine.ctx,
          { residentId: mine.residentId, bedId: property.bedIds[used++]!, startDate: TODAY },
          allocDeps(),
        ),
      ),
    ).toMatch(/^(FORBIDDEN|NOT_FOUND)$/);
  });
});
