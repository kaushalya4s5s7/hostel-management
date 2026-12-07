import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listVacantBeds } from "@/server/allocation";
import { boardFor } from "@/server/inventory/board";
import { archiveBed } from "@/server/inventory/rooms";
import { commandCentre, listOccupancy, listVacancy, listReportProperties } from "@/server/reports";
import {
  database,
  deps,
  fieldErrorsOf,
  codeOf,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";
import {
  archive,
  createProperty,
  moreBeds,
  newProperty,
  placeHold,
  placeStay,
  reportClock,
  reportDeps,
  reportOrg,
  setCondition,
} from "../support/reports";

/**
 * The command centre's first two metrics and their drill-downs against the real database as
 * app_rw (dashboard-and-reports-01): AC1 (occupancy), AC2 (sellable vacancy, equal to the board
 * and `listVacantBeds`), AC7 (scope and filters), and count = list total = rows over every page.
 */
afterAll(() => pool.end());

const clock = reportClock();
const rd = () => ({ ...reportDeps(clock), limits: { PAGE_SIZE: 3, MAX_PAGE_SIZE: 100 } });

describe("occupancy (AC1)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let p3: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("occ");
    p1 = await newProperty(org, "OC-1", 4);
    p2 = await newProperty(org, "OC-2", 4);
    p3 = await newProperty(org, "OC-3", 2);
    // P1: checked in, checked in under maintenance, expected arrival, live hold.
    await placeStay(org, { propertyId: p1.propertyId, bedId: p1.bedIds[0]!, from: "2027-01-01" });
    await placeStay(org, { propertyId: p1.propertyId, bedId: p1.bedIds[1]!, from: "2027-01-02" });
    await setCondition(org, p1.bedIds[1]!, "maintenance");
    await placeStay(org, {
      propertyId: p1.propertyId,
      bedId: p1.bedIds[2]!,
      from: "2027-01-12",
      expected: true,
    });
    await placeHold(org, {
      propertyId: p1.propertyId,
      bedId: p1.bedIds[3]!,
      expiresAt: "2027-01-11T00:00:00Z",
    });
    // P2: one checked in; an ended stay, a cancelled stay and an archived bed never count.
    await placeStay(org, { propertyId: p2.propertyId, bedId: p2.bedIds[0]!, from: "2026-12-01" });
    await placeStay(org, {
      propertyId: p2.propertyId,
      bedId: p2.bedIds[1]!,
      from: "2026-11-01",
      to: "2026-12-01",
    });
    await placeStay(org, {
      propertyId: p2.propertyId,
      bedId: p2.bedIds[2]!,
      from: "2027-01-03",
      status: "cancelled",
    });
    await archiveBed(org.ownerCtx, { bedId: p2.bedIds[3]!, reason: "removed" }, deps);
    // P3 is archived after stocking; a stay row written after that still must not count.
    await archive(org, p3.propertyId);
    await placeStay(org, { propertyId: p3.propertyId, bedId: p3.bedIds[0]!, from: "2026-12-01" });
  });

  // AC1
  it("counts exactly the checked-in active stays of active properties, maintenance beds included", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    expect(centre.metrics.occupancy).toEqual({ occupied: 3, physical: 7, ratePercent: 42.9 });
    expect(centre.properties.map((property) => property.code)).toEqual(["OC-1", "OC-2"]);
    expect(centre.asOf).toBe("2027-01-10T04:00:00.000Z");
  });

  // AC1
  it("filters to one property, and an archived property in scope shows zeros", async () => {
    const one = await commandCentre(org.ownerCtx, { propertyId: p1.propertyId }, rd());
    expect(one.metrics.occupancy).toEqual({ occupied: 2, physical: 4, ratePercent: 50 });
    const archived = await commandCentre(org.ownerCtx, { propertyId: p3.propertyId }, rd());
    expect(archived.metrics.occupancy).toEqual({ occupied: 0, physical: 0, ratePercent: 0 });
    expect(archived.metrics.vacancy).toEqual({ vacant: 0, sellable: 0 });
    const list = await listOccupancy(org.ownerCtx, { propertyId: p3.propertyId }, rd());
    expect(list).toMatchObject({ rows: [], total: 0 });
  });

  // AC1
  it("is 0 % for an organisation with no beds", async () => {
    const empty = await reportOrg("occ-empty");
    await createProperty(
      empty.ownerCtx,
      { name: "Empty House", code: "EM-1", address: "1 Road", mode: "pg" },
      deps,
    );
    const centre = await commandCentre(empty.ownerCtx, {}, rd());
    expect(centre.metrics.occupancy).toEqual({ occupied: 0, physical: 0, ratePercent: 0 });
  });

  it("lists one row per occupied stay in property, room, bed order with the check-in date", async () => {
    const list = await listOccupancy(
      org.ownerCtx,
      {},
      { ...rd(), limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
    );
    expect(list.total).toBe(3);
    expect(list.rows.map((row) => row.propertyName.slice(-4))).toEqual(["OC-1", "OC-1", "OC-2"]);
    expect(list.rows[0]).toMatchObject({ checkedInOn: "2027-01-01" });
    expect(list.rows.every((row) => row.residentName.startsWith("Resident"))).toBe(true);
  });

  // AC6 shape
  it("has a count equal to the list total and to the rows read across every page", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    const seen: string[] = [];
    let total = -1;
    for (let page = 1; page <= 3; page += 1) {
      const result = await listOccupancy(org.ownerCtx, { page }, rd());
      total = result.total;
      seen.push(...result.rows.map((row) => row.stayId));
    }
    expect(total).toBe(centre.metrics.occupancy!.occupied);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
    const beyond = await listOccupancy(org.ownerCtx, { page: 9 }, rd());
    expect(beyond.rows).toEqual([]);
  });
});

describe("sellable vacancy (AC2)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("vac");
    p1 = await newProperty(org, "VA-1", 8);
    p2 = await newProperty(org, "VA-2", 3);
    const more = await moreBeds(org, p2);
    p2.bedIds.push(...more.slice(0, 1));
    const [b0, b1, b2, b3, b4, b5, b6, b7] = p1.bedIds as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await placeStay(org, { propertyId: p1.propertyId, bedId: b0, from: "2027-01-01" });
    await setCondition(org, b1, "maintenance");
    await setCondition(org, b2, "cleaning");
    await setCondition(org, b3, "blocked");
    await placeHold(org, {
      propertyId: p1.propertyId,
      bedId: b4,
      expiresAt: "2027-01-11T00:00:00Z",
    });
    // Expired by the clock only: nothing has marked it expired.
    await placeHold(org, {
      propertyId: p1.propertyId,
      bedId: b5,
      expiresAt: "2027-01-09T00:00:00Z",
    });
    await placeStay(org, {
      propertyId: p1.propertyId,
      bedId: b6,
      from: "2027-01-15",
      expected: true,
    });
    // b7 stays vacant. P2: all four beds vacant except one ended stay (vacant again).
    await placeStay(org, {
      propertyId: p2.propertyId,
      bedId: p2.bedIds[0]!,
      from: "2026-11-01",
      to: "2026-12-01",
    });
    void b7;
  });

  // AC2
  it("counts only ready beds with no active stay and no live hold", async () => {
    const centre = await commandCentre(org.ownerCtx, { propertyId: p1.propertyId }, rd());
    // ready: b0 (occupied), b4 (live hold), b5 (expired hold), b6 (arrival), b7 -> vacant: b5, b7.
    expect(centre.metrics.vacancy).toEqual({ vacant: 2, sellable: 5 });
  });

  // AC2
  it("equals the board's Vacant count and listVacantBeds for every property", async () => {
    for (const property of [p1, p2]) {
      const board = await boardFor(
        org.ownerCtx,
        { propertyId: property.propertyId },
        reportDeps(clock),
      );
      const vacantBeds = await listVacantBeds(
        org.ownerCtx,
        { propertyId: property.propertyId },
        reportDeps(clock),
      );
      const centre = await commandCentre(org.ownerCtx, { propertyId: property.propertyId }, rd());
      expect(centre.metrics.vacancy!.vacant).toBe(board.summary.byState.vacant);
      expect(centre.metrics.vacancy!.vacant).toBe(vacantBeds.length);
    }
    const all = await commandCentre(org.ownerCtx, {}, rd());
    expect(all.metrics.vacancy).toEqual({ vacant: 2 + 6, sellable: 5 + 6 });
  });

  it("lists the vacant beds with their room type and current monthly rate", async () => {
    const list = await listVacancy(
      org.ownerCtx,
      { propertyId: p1.propertyId },
      { ...rd(), limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
    );
    expect(list.total).toBe(2);
    expect(list.rows.map((row) => row.bedId).sort()).toEqual([p1.bedIds[5]!, p1.bedIds[7]!].sort());
    expect(list.rows[0]).toMatchObject({ roomTypeName: "Dorm", monthlyPaise: null });
  });

  // AC6 shape
  it("has a count equal to the list total and to the rows over every page", async () => {
    const centre = await commandCentre(org.ownerCtx, {}, rd());
    const seen: string[] = [];
    let total = 0;
    for (let page = 1; page <= 4; page += 1) {
      const result = await listVacancy(org.ownerCtx, { page }, rd());
      total = result.total;
      seen.push(...result.rows.map((row) => row.bedId));
    }
    expect(total).toBe(centre.metrics.vacancy!.vacant);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  });
});

describe("scope and filters (AC7)", () => {
  let org: Org;
  let other: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let foreign: Awaited<ReturnType<typeof newProperty>>;

  beforeAll(async () => {
    org = await reportOrg("scope");
    other = await reportOrg("scope-other");
    p1 = await newProperty(org, "SC-1", 3);
    p2 = await newProperty(org, "SC-2", 3);
    foreign = await newProperty(other, "SC-9", 2);
    await placeStay(org, { propertyId: p1.propertyId, bedId: p1.bedIds[0]!, from: "2027-01-01" });
    await placeStay(org, { propertyId: p2.propertyId, bedId: p2.bedIds[0]!, from: "2027-01-01" });
    await placeStay(org, { propertyId: p2.propertyId, bedId: p2.bedIds[1]!, from: "2027-01-01" });
  });

  // AC7
  it("shows a warden scoped to P1 only P1's numbers and rows", async () => {
    const warden = await newStaff(org, "warden", [p1.propertyId]);
    const centre = await commandCentre(warden.ctx, {}, rd());
    expect(centre.metrics.occupancy).toMatchObject({ occupied: 1, physical: 3 });
    expect(centre.metrics.vacancy).toEqual({ vacant: 2, sellable: 3 });
    expect(centre.properties.map((property) => property.id)).toEqual([p1.propertyId]);
    const list = await listOccupancy(warden.ctx, {}, rd());
    expect(list.rows.map((row) => row.propertyId)).toEqual([p1.propertyId]);
    const options = await listReportProperties(warden.ctx, rd());
    expect(options.map((property) => property.id)).toEqual([p1.propertyId]);
  });

  // AC7
  it("answers NOT_FOUND for a property outside the scope and for another organisation's", async () => {
    const warden = await newStaff(org, "warden", [p1.propertyId]);
    expect(await codeOf(commandCentre(warden.ctx, { propertyId: p2.propertyId }, rd()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(listOccupancy(warden.ctx, { propertyId: p2.propertyId }, rd()))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(commandCentre(org.ownerCtx, { propertyId: foreign.propertyId }, rd())),
    ).toBe("NOT_FOUND");
    expect(await codeOf(listVacancy(org.ownerCtx, { propertyId: foreign.propertyId }, rd()))).toBe(
      "NOT_FOUND",
    );
  });

  // AC7
  it("rejects an unknown filter value or key with a validation error", async () => {
    expect(
      await fieldErrorsOf(commandCentre(org.ownerCtx, { propertyId: "nonsense" }, rd())),
    ).toEqual(["propertyId"]);
    expect(
      await fieldErrorsOf(
        listOccupancy(org.ownerCtx, { extra: "x" } as unknown as { page: number }, rd()),
      ),
    ).toHaveLength(1);
  });

  // AC8 (part)
  it("gives maintenance no metrics and refuses its lists", async () => {
    const maintenance = await newStaff(org, "maintenance");
    const centre = await commandCentre(maintenance.ctx, {}, rd());
    expect(centre.metrics).toEqual({});
    expect(await codeOf(listOccupancy(maintenance.ctx, {}, rd()))).toBe("FORBIDDEN");
    expect(await codeOf(listVacancy(maintenance.ctx, {}, rd()))).toBe("FORBIDDEN");
  });
});

void database;
