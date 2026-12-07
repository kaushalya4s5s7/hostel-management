import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createAdjustment, getOwnInvoice, listOwnInvoices, voidInvoice } from "@/server/billing";
import { newPortalResident } from "../support/allocation";
import {
  assertBillingInvariants,
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  placeStay,
  runCycle,
} from "../support/billing";
import { newStaff, pool } from "../support/inventory";

/**
 * The resident's invoices (billing-06, AC21; FR-15): only their own, with the fields the portal
 * shows, the detail with lines and adjustments, another resident's id is NOT_FOUND, and no other
 * resident's name is in anything they can read.
 */
afterAll(() => pool.end());

describe("the resident's own invoices (AC21)", () => {
  // AC21
  it("lists only the resident's own invoices, newest first, with number, period, total, amount due, status and due date", async () => {
    const site = await billingSite("portal", { beds: 4 });
    const asha = await newPortalResident(site.org, "Asha");
    const ravi = await newPortalResident(site.org, "Ravi");
    for (const [i, who] of [asha, ravi].entries()) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[i]!,
        residentId: who.residentId,
        from: "2026-12-01",
        ratePaise: 900_000 + i * 100_000,
        depositPaise: 500_000,
      });
    }
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2026-12-01",
      clockOn("2026-12-01"),
    );
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-02"),
    );

    const mine = await listOwnInvoices(asha.ctx, billDeps());
    const all = await invoicesOf(site.org, asha.residentId);
    // Rent and deposit invoices, not the adjustments (they show on the invoice they correct).
    expect(mine.map((i) => i.id).sort()).toEqual(
      all
        .filter((i) => i.kind !== "adjustment")
        .map((i) => i.id)
        .sort(),
    );
    expect(mine).toHaveLength(3);
    // Newest first.
    expect(mine.map((i) => i.issueDate)).toEqual(
      [...mine.map((i) => i.issueDate)].sort().reverse(),
    );
    const january = mine.find((i) => i.periodStart === "2027-01-01")!;
    expect(january).toMatchObject({
      kind: "cycle",
      status: "issued",
      totalPaise: 900_000,
      amountDuePaise: 900_000,
      dueDate: "2027-01-02",
      propertyName: "Alloc BIL1",
    });
    // None of Ravi's.
    const ravis = new Set((await invoicesOf(site.org, ravi.residentId)).map((i) => i.id));
    expect(mine.every((i) => !ravis.has(i.id))).toBe(true);
    expect(
      (await listOwnInvoices(ravi.ctx, billDeps())).every(
        (i) => !new Set(all.map((a) => a.id)).has(i.id),
      ),
    ).toBe(true);
    await assertBillingInvariants(site.org);
  });

  // AC21
  it("shows the detail with lines and adjustments, and marks a void invoice", async () => {
    const site = await billingSite("portal2", { beds: 3 });
    const asha = await newPortalResident(site.org, "Asha");
    await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      residentId: asha.residentId,
      from: "2027-01-01",
    });
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const [invoice] = await invoicesOf(site.org, asha.residentId);
    const made = await createAdjustment(
      site.org.ownerCtx,
      {
        invoiceId: invoice!.id,
        lineKind: "rent",
        amountPaise: -50_000,
        reason: "Agreed",
        idempotencyKey: randomUUID(),
      },
      billDeps(clockOn("2027-01-10")),
    );
    if (made.status !== "applied") throw new Error("expected applied");

    const detail = await getOwnInvoice(asha.ctx, { invoiceId: invoice!.id }, billDeps());
    expect(detail).toMatchObject({
      number: invoice!.number,
      totalPaise: 900_000,
      amountDuePaise: 850_000,
      adjustedTotalPaise: 850_000,
    });
    expect(detail.lines.map((l) => [l.kind, l.amountPaise])).toEqual([["rent", 900_000]]);
    expect(detail.adjustments.map((a) => [a.number, a.reason, a.totalPaise])).toEqual([
      [made.number, "manual", -50_000],
    ]);
    // The adjustment itself can be opened too.
    expect(
      (await getOwnInvoice(asha.ctx, { invoiceId: made.invoiceId }, billDeps())).adjustsNumber,
    ).toBe(invoice!.number);
    // Staff-only notes are left out for a resident.
    expect(detail.voidReason).toBeNull();
    expect(detail.pendingCorrections).toEqual([]);

    await voidInvoice(
      site.org.ownerCtx,
      { invoiceId: made.invoiceId, reason: "Mistake" },
      billDeps(clockOn("2027-01-11")),
    );
    await voidInvoice(
      site.org.ownerCtx,
      { invoiceId: invoice!.id, reason: "Entered twice" },
      billDeps(clockOn("2027-01-12")),
    );
    const voided = await getOwnInvoice(asha.ctx, { invoiceId: invoice!.id }, billDeps());
    expect(voided.status).toBe("void");
    expect(voided.voidReason).toBeNull();
    const listed = (await listOwnInvoices(asha.ctx, billDeps())).find((i) => i.id === invoice!.id)!;
    expect(listed.status).toBe("void");
  });

  // AC21
  it("answers NOT_FOUND for another resident's invoice, another organisation's and an unknown id, and shows no other name", async () => {
    const site = await billingSite("portal3", { beds: 4 });
    const asha = await newPortalResident(site.org, "Asha");
    const ravi = await newPortalResident(site.org, "Ravi Kumar Unique");
    for (const [i, who] of [asha, ravi].entries()) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[i]!,
        residentId: who.residentId,
        from: "2027-01-01",
        depositPaise: 300_000,
      });
    }
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const raviInvoice = (await invoicesOf(site.org, ravi.residentId))[0]!;
    const ashaInvoices = await listOwnInvoices(asha.ctx, billDeps());

    expect(await codeOf(getOwnInvoice(asha.ctx, { invoiceId: raviInvoice.id }, billDeps()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getOwnInvoice(asha.ctx, { invoiceId: randomUUID() }, billDeps()))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(getOwnInvoice(asha.ctx, { invoiceId: "not-a-uuid" }, billDeps()))).toBe(
      "NOT_FOUND",
    );
    const stranger = await billingSite("portal4", { beds: 2 });
    const strangerResident = await newPortalResident(stranger.org, "Stranger");
    await placeStay(stranger.org, {
      propertyId: stranger.propertyId,
      bedId: stranger.bedIds[0]!,
      residentId: strangerResident.residentId,
      from: "2027-01-01",
    });
    await runCycle(
      stranger.org,
      stranger.org.ownerCtx,
      stranger.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const foreign = (await invoicesOf(stranger.org))[0]!;
    expect(await codeOf(getOwnInvoice(asha.ctx, { invoiceId: foreign.id }, billDeps()))).toBe(
      "NOT_FOUND",
    );

    // Nothing Asha can read carries Ravi's name or anyone else's.
    let readable = JSON.stringify(ashaInvoices);
    for (const invoice of ashaInvoices) {
      readable += JSON.stringify(
        await getOwnInvoice(asha.ctx, { invoiceId: invoice.id }, billDeps()),
      );
    }
    expect(readable).not.toContain("Ravi Kumar Unique");
    expect(readable).toContain("Asha");
  });

  // AC21
  it("is for residents only: staff are refused the portal reads", async () => {
    const site = await billingSite("portal5", { beds: 2 });
    const accountant = await newStaff(site.org, "accountant", "all");
    expect(await codeOf(listOwnInvoices(accountant.ctx, billDeps()))).toBe("FORBIDDEN");
    expect(
      await codeOf(getOwnInvoice(accountant.ctx, { invoiceId: randomUUID() }, billDeps())),
    ).toBe("FORBIDDEN");
    // A resident record without an invoice yet: an empty list.
    const quiet = await newPortalResident(site.org, "Quiet");
    expect(await listOwnInvoices(quiet.ctx, billDeps())).toEqual([]);
  });
});
