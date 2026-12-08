import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { checkoutTiles, confirmExit, stayCheckout, submitNotice } from "@/server/settlement";
import {
  assertBillingInvariants,
  billDeps,
  billingSite,
  clockOn,
  placeStay,
} from "../support/billing";
import { newStaff, pool } from "../support/inventory";

// The exit's invoices are found through the request id of its audit rows, so give it one.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": "req-stay-view-1" }),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

/**
 * The stay checkout page's read model and the Checkout tiles (checkout-and-settlement-02): the
 * invoices an exit wrote are listed for a role with `ledger.view` only, and the tile counts the
 * notices whose exit date falls in the next 7 days.
 */
afterAll(() => pool.end());

describe("stayCheckout and the tiles", () => {
  it("lists the exit's invoices for ledger.view roles only and counts exits due", async () => {
    const site = await billingSite("stay-view", { beds: 3 });
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-12",
      depositPaise: 500_000,
    });
    const due = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[1]!,
      from: "2027-01-01",
    });
    const deps = billDeps(clockOn("2027-01-25"));
    await submitNotice(
      site.org.ownerCtx,
      { stayId, reason: "Desk", idempotencyKey: randomUUID() },
      deps,
    );
    // Notice given on 26 Dec: exit date 25 Jan, inside the next 7 days from 20 Jan.
    await submitNotice(
      site.org.ownerCtx,
      { stayId: due.stayId, reason: "Desk", idempotencyKey: randomUUID() },
      billDeps(clockOn("2026-12-26")),
    );
    expect((await checkoutTiles(site.org.ownerCtx, billDeps(clockOn("2027-01-20")))).exitsDue).toBe(
      1,
    );
    expect((await checkoutTiles(site.org.ownerCtx, billDeps(clockOn("2027-01-10")))).exitsDue).toBe(
      0,
    );

    await confirmExit(
      site.org.ownerCtx,
      { stayId, keysReturned: true, idempotencyKey: randomUUID() },
      deps,
    );
    const view = await stayCheckout(site.org.ownerCtx, { stayId }, deps);
    expect(view).toMatchObject({ status: "ended", endDate: "2027-01-25", keysReturned: true });
    // review-round-1 AC17: the stay was never billed before, and the exit invoices no deposit.
    expect(view.invoices.map((i) => i.kind).sort()).toEqual(["cycle"]);

    const warden = await newStaff(site.org, "warden");
    expect((await stayCheckout(warden.ctx, { stayId }, deps)).invoices).toEqual([]);
    await assertBillingInvariants(site.org);
  });
});
