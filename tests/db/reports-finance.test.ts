import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { propertyDate } from "@/lib/dates";
import { issueAdhocInvoice, voidInvoice } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import { recordExpense, voidExpense } from "@/server/expenses";
import { postTransaction } from "@/server/ledger/post";
import { recordOfflinePayment, reversePayment } from "@/server/payments";
import {
  financeLines,
  financeReport,
  financeRows,
  type FinanceRowKind,
  type FinanceRowsByKind,
} from "@/server/reports/finance";
import type { AuthzCtx } from "@/server/identity/authorize";
import { CATALOGUE, requestExport } from "@/server/reports";
import { supportCtx } from "../support/reports";
import {
  approveSettlement,
  confirmExit,
  prepareSettlement,
  recordRefund,
  settlementForStay,
  submitSettlement,
} from "@/server/settlement";
import { addProperty, codeOf, placeStay } from "../support/billing";
import { newBigOrg } from "../support/allocation";
import { database, newStaff, pool, setSubscription } from "../support/inventory";
import { adhoc, pay, payDeps } from "../support/payments";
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
 * The finance report (dashboard-and-reports-07): AC21 (accrual, cash, expenses, net), AC22
 * (dues, deposits, every figure = its drill-down's rows, every transaction sums to 0), AC23
 * (permission, scope, validation, attribution, read-only).
 *
 * Dates: payments and expenses carry the fixtures' dates (January 2027). A ledger transaction's
 * date is the day it was written, so the accrual figures are read for the real today.
 */
afterAll(() => pool.end());

/** The services on the test database. */
const fin = (ctx: AuthzCtx, input: unknown) => financeReport(ctx, input, { database });
const finRows = <K extends FinanceRowKind>(
  ctx: AuthzCtx,
  kind: K,
  input: unknown,
): Promise<FinanceRowsByKind[K]> => financeRows(ctx, kind, input, { database });

const JAN = { from: "2027-01-01", to: "2027-01-31" };
const FEB = { from: "2027-02-01", to: "2027-02-28" };
const EXIT = "2027-02-01";
/** The day the fixtures' ledger transactions are written: the real today, in India. */
const posted = propertyDate(new Date());
const TODAY = { from: posted, to: posted };

let site: SettleSite;
let p2: Awaited<ReturnType<typeof addProperty>>;
let accountant: Awaited<ReturnType<typeof newStaff>>;
let refundedPaise = 0;
let stayer: { residentId: string };

/** Σ of one ledger account over the whole organisation, read straight from the table. */
async function ledgerSum(account: string, where = sql`true`): Promise<number> {
  return withTenant(
    site.org,
    async (tx) => {
      const { rows } = await tx.execute<{ n: string }>(sql`
        select coalesce(sum(e.amount_paise), 0)::text as n
          from ledger_entries e
          join ledger_transactions t on t.id = e.transaction_id
         where e.account = ${account} and ${where}`);
      return Number(rows[0]!.n);
    },
    database,
  );
}

beforeAll(async () => {
  site = await settleSite("finance");
  accountant = await newStaff(site.org, "accountant");
  p2 = await addProperty(site, "FIN2");

  // A leaves: 9,000 rent and a 10,000 deposit paid on 2 Jan, 2,000 deducted, the rest refunded.
  const a = await leaver(site);
  // E stays: 9,000 rent and a 5,000 deposit paid on 2 Jan.
  stayer = await leaver(site, { deposit: 5_000, notice: false });
  await confirmExit(
    site.warden.ctx,
    { stayId: a.stayId, keysReturned: true, idempotencyKey: key() },
    at(EXIT),
  );
  await prepareSettlement(
    site.warden.ctx,
    { stayId: a.stayId, inspection: { items: ITEMS }, deductions: SAMPLE_DEDUCTIONS },
    at(EXIT),
  );
  const [settlement] = await settlementsOfStay(site.org, a.stayId);
  await submitSettlement(site.warden.ctx, { settlementId: settlement!.id }, at(EXIT));
  const figures = (await settlementForStay(site.org.ownerCtx, { stayId: a.stayId }, at(EXIT)))!
    .figures;
  await approveSettlement(
    accountant.ctx,
    { settlementId: settlement!.id, expectedRefundablePaise: figures.R },
    at(EXIT),
  );
  refundedPaise = figures.R;
  await recordRefund(
    accountant.ctx,
    {
      settlementId: settlement!.id,
      amountPaise: figures.R,
      method: "bank_transfer",
      reference: "UTR123456",
      paidOn: EXIT,
      idempotencyKey: key(),
    },
    at(EXIT),
  );

  // B: a 500 fee, 700 paid on 5 Jan (200 stays as advance credit).
  const b = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[site.used++]!,
    from: "2027-01-01",
  });
  await adhoc(site, b.residentId, 500, "2027-01-20", "2027-01-05");
  await pay(site, b.residentId, 700, {}, "2027-01-05");

  // C: a 300 fee, voided: its reversal takes the income back.
  const c = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[site.used++]!,
    from: "2027-01-01",
  });
  const voided = await adhoc(site, c.residentId, 300, "2027-01-20", "2027-01-05");
  await voidInvoice(
    site.org.ownerCtx,
    { invoiceId: voided.invoiceId, reason: "Raised by mistake" },
    payDeps("2027-01-06"),
  );

  // D, on the second property: a 1,000 fee, 400 paid on 6 Jan and reversed on 10 Feb.
  const d = await placeStay(site.org, {
    propertyId: p2.propertyId,
    bedId: p2.bedIds[0]!,
    from: "2027-01-01",
  });
  await issueAdhocInvoice(
    site.org.ownerCtx,
    {
      residentId: d.residentId,
      propertyId: p2.propertyId,
      dueDate: "2027-01-20",
      lines: [{ kind: "fee", description: "Charge", amountPaise: 100_000 }],
      idempotencyKey: randomUUID(),
    },
    payDeps("2027-01-05"),
  );
  const bounced = await recordOfflinePayment(
    site.accountant,
    {
      residentId: d.residentId,
      propertyId: p2.propertyId,
      amountPaise: 40_000,
      method: "cash",
      receivedOn: "2027-01-06",
      idempotencyKey: randomUUID(),
    },
    payDeps("2027-01-06"),
  );
  await reversePayment(
    site.accountant,
    { paymentId: bounced.paymentId, reason: "Counted twice" },
    payDeps("2027-02-10"),
  );

  // Expenses: 1,200 utilities (P1), 800 repairs voided (P1), 600 food (P2).
  const expense = (
    propertyId: string,
    category: "utilities" | "repairs" | "food",
    rupees: number,
  ) =>
    recordExpense(
      site.accountant,
      {
        propertyId,
        category,
        vendor: "Vendor",
        amountPaise: rupees * 100,
        spentOn: "2027-01-07",
        mode: "cash",
        idempotencyKey: randomUUID(),
      },
      payDeps("2027-01-08"),
    );
  await expense(site.propertyId, "utilities", 1_200);
  const wrong = await expense(site.propertyId, "repairs", 800);
  await voidExpense(
    site.accountant,
    { expenseId: wrong.expenseId, reason: "Entered twice" },
    payDeps("2027-01-08"),
  );
  await expense(p2.propertyId, "food", 600);

  // An opening balance (never income) with no invoice behind it: its property is the resident's
  // latest stay's. And a provider fee with no property at all.
  await withTenant(
    site.org,
    async (tx) => {
      await postTransaction(tx, {
        orgId: site.org.orgId,
        residentId: stayer.residentId,
        type: "opening_balance",
        source: { type: "import", id: randomUUID() },
        createdBy: null,
        entries: [
          { account: "receivable", amountPaise: 100_000 },
          { account: "revenue_rent", amountPaise: -100_000 },
        ],
      });
      await postTransaction(tx, {
        orgId: site.org.orgId,
        residentId: null,
        type: "provider_fee",
        source: { type: "provider_settlement", id: randomUUID() },
        createdBy: null,
        entries: [
          { account: "provider_fees", amountPaise: 5_000 },
          { account: "cash_clearing", amountPaise: -5_000 },
        ],
      });
    },
    database,
  );
});

describe("financeReport: accrual, cash, expenses, net (AC21)", () => {
  // AC21
  it("accrual income is the revenue posted in the range, by account, without deposits or opening balances", async () => {
    const report = await fin(site.accountant, TODAY);
    // Rent: A and E, 9,000 each. Fees: B 500, C 300 − 300 (void), D 1,000. Deductions: 2,000.
    expect(report.accrual).toMatchObject({
      rentPaise: 1_800_000,
      feesPaise: 150_000,
      deductionsPaise: 200_000,
      incomePaise: 2_150_000,
    });
    // The opening balance sits on revenue_rent in the ledger and is not income.
    expect(-(await ledgerSum("revenue_rent"))).toBe(1_900_000);
    // The void's reversal is its own row, in the period it was posted in.
    const rows = await finRows(site.accountant, "income", TODAY);
    expect(rows.filter((row) => row.type === "reversal").map((row) => row.feesPaise)).toEqual([
      -30_000,
    ]);
    expect(rows.some((row) => row.type === "opening_balance")).toBe(false);
  });

  // AC21
  it("cash is the money received in the range, split by where it was allocated", async () => {
    const report = await fin(site.accountant, JAN);
    // A 19,000 (9,000 + 10,000 deposit), E 14,000 (9,000 + 5,000 deposit), B 700 (500 + 200
    // credit), D 400.
    expect(report.cash).toMatchObject({
      rentAndFeesPaise: 1_890_000,
      depositsPaise: 1_500_000,
      advanceCreditPaise: 20_000,
      receivedPaise: 3_410_000,
    });
    expect(report.deposits.collectedPaise).toBe(1_500_000);
  });

  // AC21
  it("a reversal is subtracted in the period it was posted in", async () => {
    const feb = await fin(site.accountant, FEB);
    expect(feb.cash).toMatchObject({
      rentAndFeesPaise: -40_000,
      depositsPaise: 0,
      advanceCreditPaise: 0,
      receivedPaise: -40_000,
    });
    const rows = await finRows(site.accountant, "payments", FEB);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entry: "reversed", amountPaise: -40_000 });
  });

  // AC21
  it("refunds paid in the range are shown apart from the money received", async () => {
    expect(refundedPaise).toBeGreaterThan(0);
    const report = await fin(site.accountant, TODAY);
    expect(report.cash.refundsPaise).toBe(refundedPaise);
    expect((await fin(site.accountant, FEB)).cash.refundsPaise).toBe(
      posted >= FEB.from && posted <= FEB.to ? refundedPaise : 0,
    );
  });

  // AC21
  it("expenses are the non-void ones in the range by category, provider fees their own line, and net is income minus expenses", async () => {
    const jan = await fin(site.accountant, JAN);
    const by = Object.fromEntries(jan.expenses.byCategory.map((row) => [row.category, row.paise]));
    expect(by).toMatchObject({ utilities: 120_000, repairs: 0, food: 60_000, salaries: 0 });
    expect(jan.expenses.operatingPaise).toBe(180_000);
    expect(jan.cash.netPaise).toBe(
      jan.cash.rentAndFeesPaise - jan.expenses.operatingPaise - jan.expenses.providerFeesPaise,
    );

    const today = await fin(site.accountant, TODAY);
    expect(today.expenses.providerFeesPaise).toBe(5_000);
    expect(today.expenses.totalPaise).toBe(
      today.expenses.operatingPaise + today.expenses.providerFeesPaise,
    );
    expect(today.accrual.netPaise).toBe(today.accrual.incomePaise - today.expenses.totalPaise);
  });
});

describe("financeReport: dues, deposits, reconciliation (AC22)", () => {
  // AC22
  it("dues and deposit held at `to` are the ledger's balances up to then", async () => {
    const report = await fin(site.accountant, TODAY);
    expect(report.dues.receivablePaise).toBe(await ledgerSum("receivable"));
    expect(report.deposits.heldPaise).toBe(-(await ledgerSum("deposit_liability")));
    // E's 5,000 is still held; A's deposit was settled and refunded.
    expect(report.deposits.heldPaise).toBe(500_000);
    // Nothing was posted before the fixtures ran.
    const before = await fin(site.accountant, { from: "2020-01-01", to: "2020-12-31" });
    expect(before.dues.receivablePaise).toBe(0);
    expect(before.deposits.heldPaise).toBe(0);
  });

  // AC22
  it("every figure is the sum of its own drill-down's rows", async () => {
    for (const range of [TODAY, JAN, FEB]) {
      const report = await fin(site.accountant, range);
      const income = await finRows(site.accountant, "income", range);
      const payments = await finRows(site.accountant, "payments", range);
      const refunds = await finRows(site.accountant, "refunds", range);
      const fees = await finRows(site.accountant, "providerFees", range);
      const balances = await finRows(site.accountant, "balances", range);
      const expenses = await finRows(site.accountant, "expenses", range);
      const total = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, r) => n + of(r), 0);

      expect(total(income, (r) => r.rentPaise)).toBe(report.accrual.rentPaise);
      expect(total(income, (r) => r.feesPaise)).toBe(report.accrual.feesPaise);
      expect(total(income, (r) => r.deductionsPaise)).toBe(report.accrual.deductionsPaise);
      expect(total(payments, (r) => r.amountPaise)).toBe(report.cash.receivedPaise);
      expect(total(payments, (r) => r.rentAndFeesPaise)).toBe(report.cash.rentAndFeesPaise);
      expect(total(payments, (r) => r.depositsPaise)).toBe(report.cash.depositsPaise);
      expect(total(payments, (r) => r.advanceCreditPaise)).toBe(report.cash.advanceCreditPaise);
      expect(total(refunds, (r) => r.amountPaise)).toBe(report.cash.refundsPaise);
      expect(total(fees, (r) => r.amountPaise)).toBe(report.expenses.providerFeesPaise);
      expect(total(balances, (r) => r.receivablePaise)).toBe(report.dues.receivablePaise);
      expect(total(balances, (r) => r.depositHeldPaise)).toBe(report.deposits.heldPaise);
      expect(total(expenses, (r) => r.paise)).toBe(report.expenses.operatingPaise);
      for (const row of payments) {
        expect(row.rentAndFeesPaise + row.depositsPaise + row.advanceCreditPaise).toBe(
          row.amountPaise,
        );
      }
    }
  });

  // AC22 (invariant 2)
  it("every ledger transaction's entries sum to zero", async () => {
    const unbalanced = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute(sql`
            select transaction_id from ledger_entries
             group by transaction_id having sum(amount_paise) <> 0`)
        ).rows,
      database,
    );
    expect(unbalanced).toEqual([]);
  });
});

describe("financeReport: rules (AC23)", () => {
  // AC23
  it("needs report.finance: a warden and a maintenance member are refused", async () => {
    expect(await codeOf(fin(site.warden.ctx, JAN))).toBe("FORBIDDEN");
    const maintenance = await newStaff(site.org, "maintenance");
    expect(await codeOf(fin(maintenance.ctx, JAN))).toBe("FORBIDDEN");
    expect(await codeOf(finRows(site.warden.ctx, "income", JAN))).toBe("FORBIDDEN");
  });

  // AC23
  it("a property filter and a property scope limit every figure", async () => {
    const jan = await fin(site.accountant, { ...JAN, propertyId: p2.propertyId });
    expect(jan.cash.receivedPaise).toBe(40_000);
    expect(jan.cash.depositsPaise).toBe(0);
    expect(jan.expenses.operatingPaise).toBe(60_000);

    const today = await fin(site.accountant, { ...TODAY, propertyId: p2.propertyId });
    expect(today.accrual).toMatchObject({ rentPaise: 0, feesPaise: 100_000, deductionsPaise: 0 });
    // D owes the 1,000 fee again after the reversal; the first property's balances are left out.
    expect(today.dues.receivablePaise).toBe(100_000);
    expect(today.deposits.heldPaise).toBe(0);
    // The fee with no property is nobody's when a property is named.
    expect(today.expenses.providerFeesPaise).toBe(0);

    const scoped = await newStaff(site.org, "accountant", [p2.propertyId]);
    expect(await fin(scoped.ctx, TODAY)).toMatchObject({
      accrual: today.accrual,
      dues: today.dues,
      deposits: today.deposits,
    });
    expect(await codeOf(fin(scoped.ctx, { ...JAN, propertyId: site.propertyId }))).toBe(
      "NOT_FOUND",
    );
  });

  // AC23
  it("a transaction with no source takes its resident's latest stay's property", async () => {
    // The opening balance has no invoice behind it; E's stay is on the first property.
    const first = await fin(site.accountant, { ...TODAY, propertyId: site.propertyId });
    const all = await fin(site.accountant, TODAY);
    const second = await fin(site.accountant, { ...TODAY, propertyId: p2.propertyId });
    expect(first.dues.receivablePaise + second.dues.receivablePaise).toBe(all.dues.receivablePaise);
    const balances = await finRows(site.accountant, "balances", {
      ...TODAY,
      propertyId: site.propertyId,
    });
    const row = balances.find((balance) => balance.residentId === stayer.residentId);
    expect(row).toMatchObject({ receivablePaise: 100_000, depositHeldPaise: 500_000 });
  });

  // AC23
  it("another organisation's property and an unknown one are NOT_FOUND", async () => {
    const other = await newBigOrg("finance-other");
    expect(await codeOf(fin(other.ownerCtx, { ...JAN, propertyId: p2.propertyId }))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(fin(site.accountant, { ...JAN, propertyId: randomUUID() }))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(fin(site.accountant, { ...JAN, propertyId: "nope" }))).toBe("NOT_FOUND");
    // The other organisation sees none of this one's money.
    const theirs = await fin(other.ownerCtx, TODAY);
    expect(theirs.accrual.incomePaise).toBe(0);
    expect(theirs.dues.receivablePaise).toBe(0);
  });

  // AC23
  it("refuses a missing date, from after to, and a range over 366 days", async () => {
    const report = (input: unknown) => codeOf(fin(site.accountant, input));
    expect(await report({ to: "2027-01-31" })).toBe("VALIDATION_FAILED");
    expect(await report({ from: "2027-01-01" })).toBe("VALIDATION_FAILED");
    expect(await report({ from: "2027-02-01", to: "2027-01-31" })).toBe("VALIDATION_FAILED");
    expect(await report({ from: "2027-01-01", to: "2028-01-02" })).toBe("VALIDATION_FAILED");
    expect(await report({ from: "2027-13-01", to: "2027-12-31" })).toBe("VALIDATION_FAILED");
    expect(await report({ ...JAN, page: 2 })).toBe("VALIDATION_FAILED");
    // Exactly 366 days is allowed.
    expect((await fin(site.accountant, { from: "2027-01-01", to: "2028-01-01" })).from).toBe(
      "2027-01-01",
    );
  });

  // AC23
  it("a range with no postings gives zeros", async () => {
    const empty = await fin(site.accountant, { from: "2020-01-01", to: "2020-01-31" });
    expect(empty.accrual).toEqual({
      rentPaise: 0,
      feesPaise: 0,
      deductionsPaise: 0,
      incomePaise: 0,
      netPaise: 0,
    });
    expect(empty.cash).toEqual({
      rentAndFeesPaise: 0,
      depositsPaise: 0,
      advanceCreditPaise: 0,
      receivedPaise: 0,
      refundsPaise: 0,
      netPaise: 0,
    });
    expect(empty.expenses.totalPaise).toBe(0);
    expect(empty.expenses.byCategory.every((row) => row.paise === 0)).toBe(true);
  });

  // AC23
  it("works in a read-only organisation", async () => {
    const before = await fin(site.accountant, JAN);
    await setSubscription(site.org, { status: "read_only" });
    try {
      const { asOf: _asOf, ...figures } = await fin(site.accountant, JAN);
      void _asOf;
      const { asOf: _was, ...was } = before;
      void _was;
      expect(figures).toEqual(was);
    } finally {
      await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    }
  });
});

describe("the finance export (AC24)", () => {
  const ask = (ctx: AuthzCtx) =>
    codeOf(
      requestExport(
        ctx,
        { report: "finance", format: "csv", filters: JAN, idempotencyKey: randomUUID() },
        { database },
      ),
    );

  // AC24
  it("is in the catalogue with one row per figure: section, line, amount", async () => {
    expect(CATALOGUE.finance.permissions).toEqual(["report.finance"]);
    expect(CATALOGUE.finance.columns.map((column) => column.header)).toEqual([
      "Section",
      "Line",
      "Amount (₹)",
    ]);
    const report = await fin(site.accountant, JAN);
    const lines = financeLines(report);
    expect(new Set(lines.map((line) => `${line.section}/${line.line}`)).size).toBe(lines.length);
    expect(lines.find((line) => line.line === "Total received")!.paise).toBe(
      report.cash.receivedPaise,
    );
    // Deposits are their own section and never a line of income.
    expect(lines.filter((line) => line.section === "Income billed").map((l) => l.line)).toEqual([
      "Rent",
      "Fees and extras",
      "Deductions kept",
      "Total income billed",
    ]);
    expect(lines.filter((line) => line.section === "Deposits")).toHaveLength(2);
  });

  // AC24
  it("is requested only with report.finance and report.export; never in a support context", async () => {
    // A warden may export but holds no report.finance.
    expect(await ask(site.warden.ctx)).toBe("FORBIDDEN");
    const maintenance = await newStaff(site.org, "maintenance");
    expect(await ask(maintenance.ctx)).toBe("FORBIDDEN");
    expect(await ask(await supportCtx(site.org))).toBe("FORBIDDEN");
    // Bad dates are refused before anything is stored.
    expect(
      await codeOf(
        requestExport(
          site.accountant,
          {
            report: "finance",
            format: "csv",
            filters: { from: "2027-02-01", to: "2027-01-01" },
            idempotencyKey: randomUUID(),
          },
          { database },
        ),
      ),
    ).toBe("VALIDATION_FAILED");
  });
});
