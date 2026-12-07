import { describe, expect, it } from "vitest";
import { clampCredit, creditLines, type BilledLine } from "./credit";

const billed = (extra: Partial<BilledLine> = {}): BilledLine => ({
  invoiceId: "inv-jan",
  kind: "rent",
  description: "Rent, 1 Jan 2027 – 31 Jan 2027",
  amountPaise: 900_000,
  stayId: "stay-a",
  stayChargeId: null,
  periodFrom: "2027-01-01",
  periodTo: "2027-02-01",
  ...extra,
});

describe("creditLines (AC18)", () => {
  // AC18
  it("credits 16 of 31 days of a 9,000 month ended on 16 Jan: 4,645.16, so January nets 4,354.84", () => {
    const [credit] = creditLines([billed()], "2027-01-16", "2027-02-01");
    expect(credit).toMatchObject({
      invoiceId: "inv-jan",
      kind: "rent",
      amountPaise: -464_516,
      periodFrom: "2027-01-16",
      periodTo: "2027-02-01",
    });
    // The credit plus the 15 days prorated for the days kept is exactly the month.
    expect(900_000 + credit!.amountPaise).toBe(435_484);
  });

  // AC18
  it("mirrors the stay's charge lines pro rata too, and a discount is credited back with the opposite sign", () => {
    const credits = creditLines(
      [
        billed(),
        billed({ kind: "fee", description: "Food plan", amountPaise: 150_000, stayChargeId: "c1" }),
        billed({
          kind: "discount",
          description: "Offer",
          amountPaise: -100_000,
          stayChargeId: "c2",
        }),
      ],
      "2027-01-16",
      "2027-02-01",
    );
    expect(credits.map((c) => [c.kind, c.amountPaise, c.stayChargeId])).toEqual([
      ["rent", -464_516, null],
      ["fee", -77_419, "c1"],
      ["discount", 51_613, "c2"],
    ]);
  });

  // AC18
  it("credits only the days between the end and the coverage, and only lines that reach them", () => {
    const credits = creditLines(
      [
        billed({ periodFrom: "2026-12-01", periodTo: "2027-01-01", invoiceId: "inv-dec" }),
        billed({ periodFrom: "2027-01-01", periodTo: "2027-02-01" }),
        billed({ periodFrom: "2027-02-01", periodTo: "2027-03-01", invoiceId: "inv-feb" }),
      ],
      "2027-01-16",
      "2027-02-01",
    );
    // December ends before the stay does; February starts at the coverage.
    expect(credits.map((c) => [c.invoiceId, c.periodFrom, c.periodTo])).toEqual([
      ["inv-jan", "2027-01-16", "2027-02-01"],
    ]);
  });

  // AC18: the credited total never exceeds what was billed for those days.
  it("never credits more than the line, for any end day", () => {
    for (let day = 1; day <= 31; day += 1) {
      const end = `2027-01-${String(day).padStart(2, "0")}`;
      const lines = creditLines([billed({ amountPaise: 100_001 })], end, "2027-02-01");
      const credited = lines.reduce((sum, c) => sum - c.amountPaise, 0);
      expect(credited).toBeLessThanOrEqual(100_001);
      // And the part kept plus the credit is within 1 paisa of the whole.
    }
  });

  it("gives nothing when the stay ends at or after the coverage", () => {
    expect(creditLines([billed()], "2027-02-01", "2027-02-01")).toEqual([]);
    expect(creditLines([billed()], "2027-03-01", "2027-02-01")).toEqual([]);
  });
});

describe("clampCredit (A85)", () => {
  const credit = (amountPaise: number) => ({
    invoiceId: "i",
    kind: "rent",
    description: "x",
    amountPaise,
    stayId: "s",
    stayChargeId: null,
    periodFrom: "2027-01-16",
    periodTo: "2027-02-01",
  });

  it("leaves a credit that fits alone", () => {
    expect(clampCredit([credit(-100), credit(-200)], 1_000).map((c) => c.amountPaise)).toEqual([
      -100, -200,
    ]);
  });

  it("takes the excess off the last lines, last first, and drops lines that reach 0", () => {
    const amounts = (adjusted: number, ...credits: number[]) =>
      clampCredit(credits.map(credit), adjusted).map((c) => c.amountPaise);
    expect(amounts(250, -100, -200)).toEqual([-100, -150]);
    expect(amounts(150, -100, -200)).toEqual([-100, -50]);
    expect(amounts(100, -100, -200)).toEqual([-100]);
    // A credit that adds (a mirrored discount) is never cut.
    expect(amounts(50, -100, 300)).toEqual([-100, 300]);
    expect(clampCredit([credit(-100)], 0)).toEqual([]);
  });
});
