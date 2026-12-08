import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  depositPaid,
  paidBreakdown,
  refundFromPayments,
  settlementFigures,
  shortfallSuggestion,
} from "./settlement";

const R = (rupees: number) => rupees * 100;

describe("settlementFigures (AC10)", () => {
  // AC10
  it("the PRD sample: 10,000 held, 2,000 deductions, no dues leaves 8,000", () => {
    expect(
      settlementFigures({ depositHeld: R(10_000), dues: 0, deductions: [R(1500), R(500)] }),
    ).toEqual({ H: R(10_000), D: 0, Q: R(2000), O: 0, C: 0, R: R(8000), U: 0 });
  });

  // AC10
  it("unpaid rent is offset against the deposit", () => {
    const f = settlementFigures({
      depositHeld: R(10_000),
      dues: R(3000),
      deductions: [R(1500), R(500)],
    });
    expect(f).toMatchObject({ O: R(3000), R: R(5000), U: 0 });
  });

  // AC10
  it("dues larger than the deposit leave nothing to refund and the rest owed", () => {
    const f = settlementFigures({
      depositHeld: R(10_000),
      dues: R(12_000),
      deductions: [R(1500), R(500)],
    });
    expect(f).toMatchObject({ O: R(8000), R: 0, U: R(4000) });
  });

  // AC10
  it("a stay credit is refunded as credit due", () => {
    const f = settlementFigures({ depositHeld: R(10_000), dues: -319_355, deductions: [R(2000)] });
    expect(f).toMatchObject({ C: 319_355, R: R(8000) + 319_355 });
  });

  // AC10
  it("holds for random inputs (seeded)", () => {
    let seed = 20261207;
    const next = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % max;
    };
    for (let i = 0; i < 2000; i++) {
      const H = next(2_000_000);
      const D = next(3_000_000) - 1_000_000;
      const parts = Array.from({ length: next(4) }, () => next(300_000) + 1);
      const Q = parts.reduce((a, b) => a + b, 0);
      if (Q > H) continue;
      const f = settlementFigures({ depositHeld: H, dues: D, deductions: parts });
      expect(f.R).toBeGreaterThanOrEqual(0);
      expect(f.O).toBeLessThanOrEqual(Math.max(D, 0));
      expect(f.O).toBeLessThanOrEqual(H - Q);
      expect(H - Q - f.O + f.C).toBe(f.R);
    }
  });
});

describe("shortfallSuggestion (AC8)", () => {
  // AC8
  it("suggests 2,903.23 for 10 days short at 9,000 a month in a 31-day month", () => {
    expect(
      shortfallSuggestion(900_000, "2027-01-20", "2027-01-30", {
        start: "2027-01-01",
        end: "2027-02-01",
      }),
    ).toBe(290_323);
  });

  // AC8
  it("suggests nothing for an exit on or after the computed date", () => {
    const period = { start: "2027-01-01", end: "2027-02-01" };
    expect(shortfallSuggestion(900_000, "2027-01-30", "2027-01-30", period)).toBe(0);
    expect(shortfallSuggestion(900_000, "2027-01-31", "2027-01-30", period)).toBe(0);
  });
});

// review-round-1 AC5
describe("depositPaid", () => {
  it("is the deposit invoiced minus what is unpaid on its invoices, never below 0", () => {
    expect(depositPaid(900_000, 900_000)).toBe(0);
    expect(depositPaid(900_000, 500_000)).toBe(400_000);
    expect(depositPaid(900_000, 0)).toBe(900_000);
    expect(depositPaid(900_000, 1_200_000)).toBe(0);
    expect(depositPaid(900_000, -5)).toBe(900_000);
  });

  it("is labelled on the staff and the portal settlement", () => {
    for (const page of [
      "src/app/o/[orgSlug]/checkout/[stayId]/page.tsx",
      "src/app/portal/checkout/page.tsx",
    ]) {
      const source = readFileSync(page, "utf8");
      expect(source, page).toContain('["Deposit invoiced", settlement.figures.H]');
      expect(source, page).toContain('["Deposit paid", settlement.depositPaidPaise]');
    }
  });
});

// review-round-1 AC14: the refund is fixed by what was paid, not by what was invoiced.
describe("the refund from payment records", () => {
  it("equals the ledger's refundable balance whatever part of the deposit was never paid", () => {
    const amounts = [0, 100_000, 400_000, 900_000];
    for (const paid of amounts) {
      for (const unpaid of amounts) {
        for (const otherDues of [-300_000, 0, 250_000, 1_200_000]) {
          for (const deduction of [0, 150_000, 400_000]) {
            if (deduction > paid + unpaid) continue; // refused by the services (Q > H)
            const ledger = settlementFigures({
              depositHeld: paid + unpaid,
              dues: otherDues + unpaid,
              deductions: [deduction],
            });
            const fromPayments = refundFromPayments({
              depositPaid: paid,
              otherDues,
              deductions: [deduction],
            });
            const label = `paid ${paid}, unpaid ${unpaid}, dues ${otherDues}, Q ${deduction}`;
            expect(ledger.R, label).toBe(fromPayments);
            // With no unpaid deposit invoice at all, the same payments give the same refund.
            if (deduction <= paid) {
              const noInvoice = settlementFigures({
                depositHeld: paid,
                dues: otherDues,
                deductions: [deduction],
              });
              expect(noInvoice.R, label).toBe(fromPayments);
            }
          }
        }
      }
    }
  });

  it("a deposit nobody paid refunds nothing, and a credit is still returned", () => {
    expect(refundFromPayments({ depositPaid: 0, otherDues: 0, deductions: [] })).toBe(0);
    expect(refundFromPayments({ depositPaid: 0, otherDues: 500_000, deductions: [] })).toBe(0);
    expect(refundFromPayments({ depositPaid: 0, otherDues: -200_000, deductions: [] })).toBe(
      200_000,
    );
    expect(
      refundFromPayments({ depositPaid: 400_000, otherDues: 100_000, deductions: [50_000] }),
    ).toBe(250_000);
  });
});

// review-round-1 AC14
describe("paidBreakdown", () => {
  it("the reviewers' case: nothing paid, so the invoice is cancelled and no dues are offset", () => {
    const figures = settlementFigures({ depositHeld: 900_000, dues: 900_000, deductions: [] });
    expect(paidBreakdown(figures, 900_000)).toEqual({
      depositPaid: 0,
      unpaidDepositCancelled: 900_000,
      duesOffsetFromPaid: 0,
    });
  });

  it("a part-paid deposit with unpaid rent: only the rent counts as a dues offset", () => {
    // 4,000 of 9,000 paid; 1,500 rent unpaid.
    const figures = settlementFigures({ depositHeld: 900_000, dues: 650_000, deductions: [] });
    const paid = paidBreakdown(figures, 500_000);
    expect(paid).toEqual({
      depositPaid: 400_000,
      unpaidDepositCancelled: 500_000,
      duesOffsetFromPaid: 150_000,
    });
    expect(paid.depositPaid - figures.Q - paid.duesOffsetFromPaid + figures.C).toBe(figures.R);
  });

  it("a deposit paid in full: the breakdown is the ledger's own figures", () => {
    const figures = settlementFigures({ depositHeld: 900_000, dues: 300_000, deductions: [] });
    expect(paidBreakdown(figures, 0)).toEqual({
      depositPaid: 900_000,
      unpaidDepositCancelled: 0,
      duesOffsetFromPaid: 300_000,
    });
  });

  it("is shown on the staff and the portal settlement", () => {
    for (const page of [
      "src/app/o/[orgSlug]/checkout/[stayId]/page.tsx",
      "src/app/portal/checkout/page.tsx",
    ]) {
      const source = readFileSync(page, "utf8");
      expect(source, page).toContain("settlement.paid.unpaidDepositCancelled");
      expect(source, page).toContain("settlement.paid.duesOffsetFromPaid");
      expect(source, page).not.toContain("settlement.figures.O]");
    }
  });
});
