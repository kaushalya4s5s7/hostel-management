import { describe, expect, it } from "vitest";
import {
  capDiscounts,
  planStay,
  sumLines,
  type ChargeInput,
  type PlannedLine,
  type StayInput,
} from "./plan";

const rules = { billingDay: 1, cycleStartMonth: 1 };
const stay = (extra: Partial<StayInput> = {}): StayInput => ({
  id: "stay-1",
  cycle: "monthly",
  monthlyRatePaise: 900_000,
  billingStart: "2026-12-01",
  end: null,
  coverage: null,
  ...extra,
});
const charge = (extra: Partial<ChargeInput> = {}): ChargeInput => ({
  id: "charge-1",
  kind: "fee",
  description: "Food plan",
  monthlyPaise: 150_000,
  effectiveFrom: "2027-02-01",
  effectiveTo: null,
  ...extra,
});

describe("planStay (F7.1, F7.2, F7.4)", () => {
  // AC6
  it("bills a full month as one rent line and a mid-month arrival as a proration from the arrival", () => {
    const full = planStay(stay(), [], "2027-01-01", rules);
    expect(full.range).toEqual({ from: "2026-12-01", to: "2027-02-01" });
    // Never billed: catches up from the arrival, December as well.
    expect(full.lines.map((l) => [l.kind, l.amountPaise])).toEqual([
      ["rent", 900_000],
      ["rent", 900_000],
    ]);
    const arrival = planStay(stay({ billingStart: "2027-01-12" }), [], "2027-01-01", rules);
    expect(arrival.lines).toHaveLength(1);
    expect(arrival.lines[0]).toMatchObject({
      kind: "proration",
      amountPaise: 580_645,
      periodFrom: "2027-01-12",
      periodTo: "2027-02-01",
    });
    expect(arrival.lines[0]!.description).toBe("Rent, 12 Jan 2027 – 31 Jan 2027 (20 of 31 days)");
  });

  // AC7
  it("bills nothing for a stay whose coverage already reaches the target", () => {
    expect(planStay(stay({ coverage: "2027-02-01" }), [], "2027-01-01", rules)).toEqual({
      range: null,
      lines: [],
    });
    // A quarterly stay billed in January is skipped in February and March.
    const quarterly = stay({
      cycle: "quarterly",
      billingStart: "2027-01-01",
      coverage: "2027-04-01",
    });
    expect(planStay(quarterly, [], "2027-02-01", rules).lines).toEqual([]);
    expect(planStay(quarterly, [], "2027-03-01", rules).lines).toEqual([]);
    expect(planStay(quarterly, [], "2027-04-01", rules).lines.map((l) => l.amountPaise)).toEqual([
      2_700_000,
    ]);
  });

  // AC11
  it("bills a quarterly arrival on 10 Feb at the 1 Mar run for 10 Feb to 1 Apr (50 of 90 days)", () => {
    const plan = planStay(
      stay({ cycle: "quarterly", monthlyRatePaise: 800_000, billingStart: "2027-02-10" }),
      [],
      "2027-03-01",
      rules,
    );
    expect(plan.lines.map((l) => [l.kind, l.amountPaise])).toEqual([["proration", 1_333_333]]);
  });

  // AC18
  it("stops at the end of an ended stay", () => {
    const plan = planStay(
      stay({ billingStart: "2027-01-01", end: "2027-01-16" }),
      [],
      "2027-01-01",
      rules,
    );
    expect(plan.range).toEqual({ from: "2027-01-01", to: "2027-01-16" });
    expect(plan.lines.map((l) => l.amountPaise)).toEqual([435_484]);
  });

  // AC13
  it("bills a charge from the 1 Feb run, a proration for a stay not yet billed, and none after it ends", () => {
    const fee = planStay(stay({ coverage: "2027-02-01" }), [charge()], "2027-02-01", rules);
    expect(fee.lines.map((l) => [l.kind, l.amountPaise, l.stayChargeId])).toEqual([
      ["rent", 900_000, null],
      ["fee", 150_000, "charge-1"],
    ]);
    // Checked in on 15 Jan, not billed yet: rent and fee prorated over the same 17 of 31 days.
    const arrival = planStay(
      stay({ billingStart: "2027-01-15" }),
      [charge({ effectiveFrom: "2027-01-15" })],
      "2027-01-01",
      rules,
    );
    expect(arrival.lines.map((l) => [l.kind, l.amountPaise])).toEqual([
      ["proration", 493_548],
      ["fee", 82_258],
    ]);
    // A 1,000 discount from 1 Feb to 1 Mar: −1,000 in February, nothing in March.
    const discount = charge({
      id: "d",
      kind: "discount",
      description: "Offer",
      monthlyPaise: 100_000,
      effectiveTo: "2027-03-01",
    });
    const feb = planStay(stay({ coverage: "2027-02-01" }), [discount], "2027-02-01", rules);
    expect(feb.lines.map((l) => l.amountPaise)).toEqual([900_000, -100_000]);
    const mar = planStay(stay({ coverage: "2027-03-01" }), [discount], "2027-03-01", rules);
    expect(mar.lines.map((l) => l.amountPaise)).toEqual([900_000]);
  });

  // AC13
  it("applies a charge dated before the coverage only from the coverage", () => {
    const plan = planStay(
      stay({ coverage: "2027-02-01" }),
      [charge({ effectiveFrom: "2027-01-15" })],
      "2027-02-01",
      rules,
    );
    const fee = plan.lines.find((l) => l.kind === "fee")!;
    expect([fee.periodFrom, fee.periodTo, fee.amountPaise]).toEqual([
      "2027-02-01",
      "2027-03-01",
      150_000,
    ]);
  });

  // AC13
  it("scales a monthly charge to the cycle's period and drops a charge outside the piece", () => {
    const plan = planStay(
      stay({ cycle: "quarterly", billingStart: "2027-01-01" }),
      [
        charge({ effectiveFrom: "2027-01-01" }),
        charge({ id: "later", effectiveFrom: "2027-06-01" }),
      ],
      "2027-01-01",
      rules,
    );
    expect(plan.lines.map((l) => [l.kind, l.stayChargeId, l.amountPaise])).toEqual([
      ["rent", null, 2_700_000],
      ["fee", "charge-1", 450_000],
    ]);
  });

  // AC5
  it("leaves out lines of amount zero (a stay with rate 0 and no charges has nothing to invoice)", () => {
    expect(planStay(stay({ monthlyRatePaise: 0 }), [], "2027-01-01", rules).lines).toEqual([]);
  });
});

describe("capDiscounts (AC14)", () => {
  const line = (kind: PlannedLine["kind"], amountPaise: number): PlannedLine => ({
    kind,
    description: kind,
    amountPaise,
    stayId: "s",
    stayChargeId: null,
    periodFrom: null,
    periodTo: null,
    capped: false,
  });

  // AC14
  it("cuts the excess from the last negative line: rent 9,000 + extra 500, discounts 6,000 + concession 4,000", () => {
    const capped = capDiscounts([
      line("rent", 900_000),
      line("extra", 50_000),
      line("discount", -600_000),
      line("concession", -400_000),
    ]);
    expect(capped.map((l) => [l.amountPaise, l.capped])).toEqual([
      [900_000, false],
      [50_000, false],
      [-600_000, false],
      [-350_000, true],
    ]);
    expect(sumLines(capped)).toBe(0);
  });

  // AC14
  it("cuts several lines last first when one is not enough, and never touches the positive lines", () => {
    const capped = capDiscounts([
      line("rent", 100_000),
      line("discount", -80_000),
      line("concession", -50_000),
      line("discount", -50_000),
    ]);
    expect(capped.map((l) => l.amountPaise)).toEqual([100_000, -80_000, -20_000, 0]);
    expect(capped.map((l) => l.capped)).toEqual([false, false, true, true]);
    expect(sumLines(capped)).toBe(0);
  });

  // AC14
  it("leaves an invoice alone when the discounts fit, and never mutates its input", () => {
    const input = [line("rent", 900_000), line("discount", -100_000)];
    const copy = JSON.stringify(input);
    const capped = capDiscounts(input);
    expect(capped.map((l) => l.amountPaise)).toEqual([900_000, -100_000]);
    expect(capped.some((l) => l.capped)).toBe(false);
    expect(JSON.stringify(input)).toBe(copy);
  });
});
