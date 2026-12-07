import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  confirmExit,
  disputeSettlement,
  ownSettlement,
  prepareSettlement,
  settlementForStay,
  submitSettlement,
} from "@/server/settlement";
import { newPortalResident } from "../support/allocation";
import { codeOf, pool } from "../support/inventory";
import {
  at,
  ITEMS,
  key,
  leaver,
  SAMPLE_DEDUCTIONS,
  settleSite,
  settlementsOfStay,
  type SettleSite,
} from "../support/settlement";

/**
 * The resident's own settlement (checkout-and-settlement-04, AC21): own record only, drafts
 * hidden, the staff page's figures, another resident's id is NOT_FOUND, and a resident who has
 * checked out can still read it.
 */
afterAll(() => pool.end());

const EXIT = "2027-02-01";
let site: SettleSite;
beforeAll(async () => {
  site = await settleSite("portal");
});

describe("portal settlement (AC21)", () => {
  // AC21
  it("hides a draft, then shows the staff figures once submitted, to a checked-out resident", async () => {
    const mine = await newPortalResident(site.org, "Mine");
    const other = await newPortalResident(site.org, "Other");
    const l = await leaver(site, { residentId: mine.residentId });
    await leaver(site, { residentId: other.residentId });
    await confirmExit(
      site.warden.ctx,
      { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
      at(EXIT),
    );
    await prepareSettlement(
      site.warden.ctx,
      { stayId: l.stayId, inspection: { items: ITEMS }, deductions: SAMPLE_DEDUCTIONS },
      at(EXIT),
    );
    expect(await ownSettlement(mine.ctx, at(EXIT))).toBeNull();

    const [row] = await settlementsOfStay(site.org, l.stayId);
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    const own = await ownSettlement(mine.ctx, at(EXIT));
    const staff = await settlementForStay(site.warden.ctx, { stayId: l.stayId }, at(EXIT));
    expect(own).toMatchObject({ id: row!.id, status: "pending_approval" });
    expect(own!.figures).toEqual(staff!.figures);
    expect(own!.deductions).toHaveLength(2);

    // The other resident has no settlement, and can't dispute mine.
    expect(await ownSettlement(other.ctx, at(EXIT))).toBeNull();
    expect(
      await codeOf(disputeSettlement(other.ctx, { settlementId: row!.id, reason: "x" }, at(EXIT))),
    ).toBe("NOT_FOUND");
    // Staff have no "own" settlement.
    expect(await codeOf(ownSettlement(site.warden.ctx, at(EXIT)))).toBe("FORBIDDEN");
  });
});
