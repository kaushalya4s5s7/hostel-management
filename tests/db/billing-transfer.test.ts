import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { assignBed, checkIn, transferResident } from "@/server/allocation";
import { addStayCharge, getInvoice } from "@/server/billing";
import {
  addProperty,
  assertBillingInvariants,
  auditCount,
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  linesOf,
  newResident,
  runCycle,
  runRow,
  type Site,
} from "../support/billing";
import { database, pool } from "../support/inventory";

/**
 * A transfer in the middle of a billed period (billing-05, AC18; spec "Credits for an ended
 * stay", A82, F3 AC "mid-month transfer totals reconcile"): the stay that ended is credited for
 * the days after its end, the new stay is billed from the transfer, and the totals reconcile.
 */
afterAll(() => pool.end());

const key = () => randomUUID();

/** An owner-made check-in on 1 Jan 2027 on bed `bed`, rate 9,000, monthly. */
async function arrival(site: Site, bed: number, rate = 900_000) {
  const clock = clockOn("2027-01-01");
  const residentId = await newResident(site.org);
  const { stayId } = await assignBed(
    site.org.ownerCtx,
    {
      residentId,
      bedId: site.bedIds[bed]!,
      startDate: "2027-01-01",
      monthlyRatePaise: rate,
      depositPaise: 0,
      billingCycle: "monthly",
      idempotencyKey: key(),
    },
    { database, clock },
  );
  await checkIn(
    site.org.ownerCtx,
    { stayId, rulesAck: true, keysIssued: true, idempotencyKey: key() },
    { database, clock },
  );
  return { residentId, stayId };
}

const transfer = (site: Site, stayId: string, toBedId: string, rate: number) =>
  transferResident(
    site.org.ownerCtx,
    {
      stayId,
      toBedId,
      reason: "Moving to a bigger room",
      newRatePaise: rate,
      idempotencyKey: key(),
    },
    { database, clock: clockOn("2027-01-16") },
  );

describe("a transfer on 16 Jan after January was billed (AC18)", () => {
  // AC18
  it("credits January for the 16 days after the old stay ended and bills the new stay from the 16th", async () => {
    const site = await billingSite("tr-main", { beds: 4 });
    const { residentId, stayId } = await arrival(site, 0);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const [january] = await invoicesOf(site.org, residentId);
    expect(january).toMatchObject({ kind: "cycle", total_paise: "900000" });

    // The transfer on 16 Jan to a bed at 12,400.
    const moved = await transfer(site, stayId, site.bedIds[1]!, 1_240_000);
    expect(moved.effectiveDate).toBe("2027-01-16");

    const february = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    const invoices = await invoicesOf(site.org, residentId);
    const credit = invoices.find((i) => i.kind === "adjustment")!;
    expect(credit).toMatchObject({
      adjusts_invoice_id: january!.id,
      adjustment_reason: "stay_credit",
      total_paise: "-464516",
      status: "issued",
    });
    const creditLines = await linesOf(site.org, credit.id);
    expect(
      creditLines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to, l.stay_id]),
    ).toEqual([["rent", "-464516", "2027-01-16", "2027-02-01", stayId]]);

    // February's invoice: 16 Jan to 1 Feb prorated at the new rate, and the full month.
    const feb = invoices.find((i) => i.kind === "cycle" && i.period_start === "2027-02-01")!;
    const febLines = await linesOf(site.org, feb.id);
    expect(
      febLines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to, l.stay_id]),
    ).toEqual([
      ["proration", "640000", "2027-01-16", "2027-02-01", moved.stayId],
      ["rent", "1240000", "2027-02-01", "2027-03-01", moved.stayId],
    ]);

    // January's net is the 15-day proration: 4,354.84.
    const detail = await getInvoice(
      site.org.ownerCtx,
      { invoiceId: january!.id },
      billDeps(clockOn("2027-02-01")),
    );
    expect(detail.adjustedTotalPaise).toBe(435_484);
    expect(detail.amountDuePaise).toBe(435_484);

    const run = await runRow(site.org, february.runId);
    expect(run).toMatchObject({ status: "completed", credits_issued: 1, invoices_issued: 1 });
    // The run's total is the net: the February invoice less the credit.
    expect(run.total_paise).toBe(String(1_880_000 - 464_516));
    expect(await auditCount(site.org, "invoice.credited")).toBe(1);
    await assertBillingInvariants(site.org);

    // A second pass adds no credit and no invoice.
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    expect((await invoicesOf(site.org, residentId)).map((i) => i.number)).toEqual(
      invoices.map((i) => i.number),
    );
    expect(await auditCount(site.org, "invoice.credited")).toBe(1);
    await assertBillingInvariants(site.org);
  });

  // AC18
  it("mirrors the old stay's charges pro rata, and the new stay carries them on", async () => {
    const site = await billingSite("tr-charge", { beds: 4 });
    const { residentId, stayId } = await arrival(site, 0);
    await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "fee",
        description: "Food plan",
        monthlyPaise: 150_000,
        effectiveFrom: "2027-01-01",
        idempotencyKey: key(),
      },
      billDeps(clockOn("2027-01-01")),
    );
    await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "discount",
        description: "Offer",
        monthlyPaise: 100_000,
        effectiveFrom: "2027-01-01",
        idempotencyKey: key(),
      },
      billDeps(clockOn("2027-01-01")),
    );
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const moved = await transfer(site, stayId, site.bedIds[1]!, 1_240_000);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );

    const credit = (await invoicesOf(site.org, residentId)).find((i) => i.kind === "adjustment")!;
    const lines = await linesOf(site.org, credit.id);
    // 16 of 31 days of each January line: rent −4,645.16, fee −774.19, discount +516.13.
    expect(lines.map((l) => [l.kind, l.amount_paise])).toEqual([
      ["rent", "-464516"],
      ["fee", "-77419"],
      ["discount", "51613"],
    ]);
    expect(credit.total_paise).toBe(String(-464_516 - 77_419 + 51_613));
    // The new stay is billed the same charges from the 16th (they follow the transfer).
    const feb = (await invoicesOf(site.org, residentId)).find(
      (i) => i.kind === "cycle" && i.period_start === "2027-02-01",
    )!;
    const febLines = await linesOf(site.org, feb.id);
    expect(
      febLines.filter((l) => l.kind === "fee").map((l) => [l.stay_id, l.amount_paise]),
    ).toEqual([
      [moved.stayId, "77419"],
      [moved.stayId, "150000"],
    ]);
    await assertBillingInvariants(site.org);
  });

  // AC18
  it("credits in the old property and bills the new stay in the new property's run for a cross-property transfer", async () => {
    const site = await billingSite("tr-cross", { beds: 3 });
    const annexe = await addProperty(site, "BIL2");
    const { residentId, stayId } = await arrival(site, 0);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const moved = await transfer(site, stayId, annexe.bedIds[0]!, 1_240_000);
    expect(moved.toBedId).toBe(annexe.bedIds[0]);

    // The old property's run credits January; it has nothing else for this resident.
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    let invoices = await invoicesOf(site.org, residentId);
    expect(invoices.map((i) => [i.kind, i.property_id, i.total_paise])).toEqual([
      ["cycle", site.propertyId, "900000"],
      ["adjustment", site.propertyId, "-464516"],
    ]);
    // The new property's run bills the new stay: 16 Jan to 1 Mar.
    await runCycle(
      site.org,
      site.org.ownerCtx,
      annexe.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    invoices = await invoicesOf(site.org, residentId);
    const created = invoices.find((i) => i.property_id === annexe.propertyId)!;
    expect(created.kind).toBe("cycle");
    expect(created.total_paise).toBe(String(640_000 + 1_240_000));
    await assertBillingInvariants(site.org);
  });

  // AC18
  it("credits nothing for a stay that ended before it was billed past its end", async () => {
    const site = await billingSite("tr-early", { beds: 4 });
    const { residentId, stayId } = await arrival(site, 0);
    // Transferred on 16 Jan before any run: no credit is needed, each stay is billed its own days.
    await transfer(site, stayId, site.bedIds[1]!, 1_240_000);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    const invoices = await invoicesOf(site.org, residentId);
    expect(invoices.filter((i) => i.kind === "adjustment")).toEqual([]);
    const lines = await linesOf(site.org, invoices[0]!.id);
    expect(
      lines.map((l) => [
        l.stay_id === stayId ? "old" : "new",
        l.kind,
        l.amount_paise,
        l.period_from,
        l.period_to,
      ]),
    ).toEqual([
      ["old", "proration", "435484", "2027-01-01", "2027-01-16"],
      ["new", "proration", "640000", "2027-01-16", "2027-02-01"],
      ["new", "rent", "1240000", "2027-02-01", "2027-03-01"],
    ]);
    await assertBillingInvariants(site.org);
  });
});
