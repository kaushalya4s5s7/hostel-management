import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { getOwnPayment, getOwnPayments, listOwnReceipts } from "@/server/payments/portal";
import { newPortalResident } from "../support/allocation";
import { billDeps, codeOf, placeStay } from "../support/billing";
import { database, pool } from "../support/inventory";
import { adhoc, pay, paySite } from "../support/payments";

/** Resident A never reads B's or C's payments or receipts (resident-portal-06, AC15). */
afterAll(() => pool.end());

describe("portal isolation (AC15)", () => {
  // AC15
  it("answers NOT_FOUND for another resident's or organisation's payment; lists hold only own rows", async () => {
    const site1 = await paySite("portal-iso1", 3);
    const site2 = await paySite("portal-iso2", 2);
    const a = await newPortalResident(site1.org, "A");
    const b = await newPortalResident(site1.org, "B");
    const c = await newPortalResident(site2.org, "C");
    const placed: [typeof site1, typeof a, number][] = [
      [site1, a, 0],
      [site1, b, 1],
      [site2, c, 0],
    ];
    const payments: string[] = [];
    for (const [site, who, bed] of placed) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[bed]!,
        residentId: who.residentId,
        from: "2026-12-01",
        depositPaise: 0,
      });
      await adhoc(site, who.residentId, 3000, "2027-01-01");
      payments.push((await pay(site, who.residentId, 1000)).paymentId);
    }
    const [pa, pb, pc] = payments as [string, string, string];
    expect(await getOwnPayment(a.ctx, { paymentId: pa }, billDeps())).toMatchObject({ id: pa });
    for (const foreign of [pb, pc]) {
      expect(await codeOf(getOwnPayment(a.ctx, { paymentId: foreign }, billDeps()))).toBe(
        "NOT_FOUND",
      );
    }
    const receipts = await listOwnReceipts(a.ctx, {}, billDeps());
    expect(receipts.rows.map((r) => r.id)).toEqual([pa]);
    expect((await getOwnPayments(a.ctx, billDeps())).payments.map((p) => p.id)).toEqual([pa]);
    // RLS only: org 1's context, with no application filter, sees none of org 2's payments.
    const seen = await withTenant(
      { orgId: site1.org.orgId },
      async (tx) =>
        (await tx.execute<{ id: string }>(sql`select id from payments where id = ${pc}`)).rows,
      database,
    );
    expect(seen).toEqual([]);
  });
});
