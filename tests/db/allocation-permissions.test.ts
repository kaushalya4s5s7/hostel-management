import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  transferResident,
} from "@/server/allocation";
import { boardFor } from "@/server/inventory/board";
import {
  allocDeps,
  moreBeds,
  newBigOrg,
  newPortalResident,
  newProperty,
  newResident,
  staysOfResident,
  TODAY,
} from "../support/allocation";
import { codeOf, newStaff, pool, type Org, type Role } from "../support/inventory";

/**
 * The permission matrix of allocation (allocation-and-check-in-06, AC16, doc 03 §3.5): owner,
 * admin and warden hold, assign, cancel, check in and transfer inside their property scope;
 * accountant, maintenance and a resident can do none of them; a warden scoped to one property
 * gets NOT_FOUND on another's bed, stay or resident; `stay.backdate` is for owner and admin.
 * (A read-only organisation is covered in read-only.test.ts.)
 */
afterAll(() => pool.end());

const key = () => randomUUID();
const terms = {
  monthlyRatePaise: 850_000,
  depositPaise: 1_700_000,
  billingCycle: "monthly" as const,
};
const MOVED_IN = "2026-11-20";
const ACTIONS = [
  "holdBed",
  "assignBed",
  "cancelAllocation",
  "checkIn",
  "transferResident",
] as const;
type ActionName = (typeof ACTIONS)[number];

describe("the allocation permission matrix (AC16)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let freeBeds1: string[];
  let freeBeds2: string[];

  beforeAll(async () => {
    org = await newBigOrg("perm");
    p1 = await newProperty(org, "PM-1", 20);
    freeBeds1 = [...p1.bedIds, ...(await moreBeds(org, p1)), ...(await moreBeds(org, p1))];
    p2 = await newProperty(org, "PM-2", 8);
    freeBeds2 = [...p2.bedIds];
  });

  const takeBed = (property: 1 | 2) => (property === 1 ? freeBeds1 : freeBeds2).pop()!;

  /** An expected arrival, made by the owner. */
  async function arrival(property: 1 | 2 = 1) {
    const residentId = await newResident(org);
    const { stayId } = await assignBed(
      org.ownerCtx,
      { residentId, bedId: takeBed(property), startDate: TODAY, ...terms, idempotencyKey: key() },
      allocDeps(),
    );
    return { residentId, stayId };
  }

  /** A resident living in a bed since MOVED_IN. */
  async function living(property: 1 | 2 = 1) {
    const made = await arrival(property);
    await checkIn(
      org.ownerCtx,
      {
        stayId: made.stayId,
        rulesAck: true,
        keysIssued: true,
        arrivalDate: MOVED_IN,
        idempotencyKey: key(),
      },
      allocDeps(),
    );
    return made;
  }

  /** The five actions, each with fresh data in `property`, run as `ctx`. */
  async function attempt(
    ctx: Parameters<typeof holdBed>[0],
    name: ActionName,
    property: 1 | 2 = 1,
  ) {
    switch (name) {
      case "holdBed":
        return codeOf(
          holdBed(
            ctx,
            { residentId: await newResident(org), bedId: takeBed(property), startDate: TODAY },
            allocDeps(),
          ),
        );
      case "assignBed":
        return codeOf(
          assignBed(
            ctx,
            {
              residentId: await newResident(org),
              bedId: takeBed(property),
              startDate: TODAY,
              ...terms,
              idempotencyKey: key(),
            },
            allocDeps(),
          ),
        );
      case "cancelAllocation":
        return codeOf(
          cancelAllocation(
            ctx,
            { stayId: (await arrival(property)).stayId, reason: "Test" },
            allocDeps(),
          ),
        );
      case "checkIn":
        return codeOf(
          checkIn(
            ctx,
            {
              stayId: (await arrival(property)).stayId,
              rulesAck: true,
              keysIssued: true,
              idempotencyKey: key(),
            },
            allocDeps(),
          ),
        );
      case "transferResident":
        return codeOf(
          transferResident(
            ctx,
            {
              stayId: (await living(property)).stayId,
              toBedId: takeBed(property),
              reason: "Test",
              idempotencyKey: key(),
            },
            allocDeps(),
          ),
        );
    }
  }

  // AC16
  it.each([["owner"], ["admin"], ["warden"]] as const)(
    "%s can hold, assign, cancel, check in and transfer",
    async (role) => {
      const ctx =
        role === "owner"
          ? org.ownerCtx
          : (await newStaff(org, role, role === "warden" ? [p1.propertyId] : "all")).ctx;
      for (const name of ACTIONS)
        expect([role, name, await attempt(ctx, name)]).toEqual([role, name, "ok"]);
    },
  );

  // AC16
  it.each([["accountant"], ["maintenance"]] as const)(
    "%s → FORBIDDEN on all five and nothing is written",
    async (role) => {
      const ctx = (await newStaff(org, role)).ctx;
      // the data each action needs exists already; only the permission is under test
      const made = await arrival();
      const mover = await living();
      const resident = await newResident(org);
      const results = {
        holdBed: await codeOf(
          holdBed(ctx, { residentId: resident, bedId: takeBed(1), startDate: TODAY }, allocDeps()),
        ),
        assignBed: await codeOf(
          assignBed(
            ctx,
            {
              residentId: resident,
              bedId: takeBed(1),
              startDate: TODAY,
              ...terms,
              idempotencyKey: key(),
            },
            allocDeps(),
          ),
        ),
        cancelAllocation: await codeOf(
          cancelAllocation(ctx, { stayId: made.stayId, reason: "No" }, allocDeps()),
        ),
        checkIn: await codeOf(
          checkIn(
            ctx,
            { stayId: made.stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
            allocDeps(),
          ),
        ),
        transferResident: await codeOf(
          transferResident(
            ctx,
            { stayId: mover.stayId, toBedId: takeBed(1), reason: "No", idempotencyKey: key() },
            allocDeps(),
          ),
        ),
      };
      expect(results).toEqual(Object.fromEntries(ACTIONS.map((name) => [name, "FORBIDDEN"])));
      expect(await staysOfResident(org, resident)).toHaveLength(0);
      expect((await staysOfResident(org, made.residentId))[0]!.status).toBe("active");
      expect((await staysOfResident(org, made.residentId))[0]!.checked_in_at).toBeNull();
      expect((await staysOfResident(org, mover.residentId))[0]!.status).toBe("active");
    },
  );

  // AC16
  it("a resident → FORBIDDEN or NOT_FOUND on all five", async () => {
    const portal = await newPortalResident(org);
    const made = await arrival();
    for (const name of ACTIONS) {
      const code =
        name === "holdBed"
          ? await codeOf(
              holdBed(
                portal.ctx,
                { residentId: portal.residentId, bedId: takeBed(1), startDate: TODAY },
                allocDeps(),
              ),
            )
          : name === "assignBed"
            ? await codeOf(
                assignBed(
                  portal.ctx,
                  {
                    residentId: portal.residentId,
                    bedId: takeBed(1),
                    startDate: TODAY,
                    ...terms,
                    idempotencyKey: key(),
                  },
                  allocDeps(),
                ),
              )
            : name === "cancelAllocation"
              ? await codeOf(
                  cancelAllocation(portal.ctx, { stayId: made.stayId, reason: "No" }, allocDeps()),
                )
              : name === "checkIn"
                ? await codeOf(
                    checkIn(
                      portal.ctx,
                      {
                        stayId: made.stayId,
                        rulesAck: true,
                        keysIssued: true,
                        idempotencyKey: key(),
                      },
                      allocDeps(),
                    ),
                  )
                : await codeOf(
                    transferResident(
                      portal.ctx,
                      {
                        stayId: made.stayId,
                        toBedId: takeBed(1),
                        reason: "No",
                        idempotencyKey: key(),
                      },
                      allocDeps(),
                    ),
                  );
      expect([name, code]).toEqual([name, expect.stringMatching(/^(FORBIDDEN|NOT_FOUND)$/)]);
    }
  });

  // AC16
  it("a warden scoped to P1 acting on a P2 bed, stay or resident → NOT_FOUND", async () => {
    const warden = (await newStaff(org, "warden", [p1.propertyId])).ctx;
    const inP2 = await arrival(2);
    const mover = await living(2);
    const p1Resident = await newResident(org);
    const p2Resident = inP2.residentId;
    const calls: Record<string, Promise<string>> = {
      "hold: P2 bed": codeOf(
        holdBed(
          warden,
          { residentId: p1Resident, bedId: takeBed(2), startDate: TODAY },
          allocDeps(),
        ),
      ),
      "hold: P2 resident": codeOf(
        holdBed(
          warden,
          { residentId: p2Resident, bedId: takeBed(1), startDate: TODAY },
          allocDeps(),
        ),
      ),
      "assign: P2 bed": codeOf(
        assignBed(
          warden,
          {
            residentId: p1Resident,
            bedId: takeBed(2),
            startDate: TODAY,
            ...terms,
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      ),
      "cancel: P2 stay": codeOf(
        cancelAllocation(warden, { stayId: inP2.stayId, reason: "No" }, allocDeps()),
      ),
      "check in: P2 stay": codeOf(
        checkIn(
          warden,
          { stayId: inP2.stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
          allocDeps(),
        ),
      ),
      "transfer: P2 stay": codeOf(
        transferResident(
          warden,
          { stayId: mover.stayId, toBedId: takeBed(1), reason: "No", idempotencyKey: key() },
          allocDeps(),
        ),
      ),
      "transfer: into a P2 bed": codeOf(
        transferResident(
          warden,
          {
            stayId: (await living(1)).stayId,
            toBedId: takeBed(2),
            reason: "No",
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      ),
    };
    for (const [name, promise] of Object.entries(calls)) {
      expect([name, await promise]).toEqual([name, "NOT_FOUND"]);
    }
    expect((await staysOfResident(org, inP2.residentId))[0]!.checked_in_at).toBeNull();
  });

  // AC16
  it("stay.backdate is for owner and admin only: a warden gets BACKDATE_NOT_ALLOWED on check-in and transfer", async () => {
    const admin = (await newStaff(org, "admin")).ctx;
    const warden = (await newStaff(org, "warden", [p1.propertyId])).ctx;
    const backdatedCheckIn = async (ctx: Parameters<typeof holdBed>[0]) =>
      codeOf(
        checkIn(
          ctx,
          {
            stayId: (await arrival()).stayId,
            rulesAck: true,
            keysIssued: true,
            arrivalDate: "2026-12-04",
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      );
    expect(await backdatedCheckIn(org.ownerCtx)).toBe("ok");
    expect(await backdatedCheckIn(admin)).toBe("ok");
    expect(await backdatedCheckIn(warden)).toBe("BACKDATE_NOT_ALLOWED");

    const backdatedTransfer = async (ctx: Parameters<typeof holdBed>[0]) =>
      codeOf(
        transferResident(
          ctx,
          {
            stayId: (await living()).stayId,
            toBedId: takeBed(1),
            effectiveDate: "2026-12-03",
            reason: "Earlier",
            idempotencyKey: key(),
          },
          allocDeps(),
        ),
      );
    expect(await backdatedTransfer(org.ownerCtx)).toBe("ok");
    expect(await backdatedTransfer(admin)).toBe("ok");
    expect(await backdatedTransfer(warden)).toBe("BACKDATE_NOT_ALLOWED");
  });

  // AC16
  it("accountant and maintenance see the board's states, with no resident names", async () => {
    const made = await arrival();
    const roles: Role[] = ["accountant", "maintenance"];
    for (const role of roles) {
      const ctx = (await newStaff(org, role)).ctx;
      const board = await boardFor(ctx, { propertyId: p1.propertyId }, allocDeps());
      expect(board.summary.byState.reserved).toBeGreaterThan(0);
      expect(board.summary.byState.occupied).toBeGreaterThan(0);
      const text = JSON.stringify(board);
      const [resident] = await staysOfResident(org, made.residentId);
      expect(resident).toBeDefined();
      expect(text).not.toMatch(/Resident \d+/);
    }
  });
});
