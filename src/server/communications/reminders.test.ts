import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  candidateInvoicesSql,
  candidateWindow,
  REMINDER_KINDS,
  REMINDER_STATUSES,
  stageOfDedupKey,
} from "./reminders";

describe("the sweep's query", () => {
  const dialect = new PgDialect();
  const query = dialect.sqlToQuery(
    candidateInvoicesSql({
      orgId: "00000000-0000-4000-8000-000000000001",
      afterId: null,
      chunk: 500,
      window: { from: "2027-02-01", to: "2027-02-14" },
    }),
  );

  // AC6: payment state is read only through amountDue and the two statuses.
  it("filters on the statuses issued and partially_paid and the three payable kinds", () => {
    expect([...REMINDER_STATUSES]).toEqual(["issued", "partially_paid"]);
    expect([...REMINDER_KINDS]).toEqual(["cycle", "adhoc", "deposit"]);
    for (const value of [...REMINDER_STATUSES, ...REMINDER_KINDS]) {
      expect(query.params).toContain(value);
    }
    expect(query.params).not.toContain("paid");
    expect(query.params).not.toContain("void");
  });

  // AC6
  it("never reads totals, adjustments or allocations itself", () => {
    expect(query.sql).not.toMatch(/total_paise|allocat|payment|adjust|ledger/i);
    const source = readFileSync("src/server/communications/reminders.ts", "utf8");
    expect(source).toContain('import { amountDue } from "../billing/balance"');
    expect(source).not.toMatch(/allocatedPaise|total_paise|ledger_/);
    expect(source).not.toMatch(/from "\.\.\/billing\/(?!balance")/);
  });
});

describe("candidateWindow", () => {
  it("covers every due date whose current stage could be today's", () => {
    expect(candidateWindow("2027-02-10", [-3, 0, 3], 2)).toEqual({
      from: "2027-02-04",
      to: "2027-02-14",
    });
    expect(candidateWindow("2027-02-10", [0], 0)).toEqual({ from: "2027-02-09", to: "2027-02-11" });
  });
});

describe("stageOfDedupKey", () => {
  it("reads the stage from a reminder delivery's key", () => {
    const id = "0b9a7f5e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
    expect(stageOfDedupKey(`reminder:${id}:-3:user-1:email`)).toBe(-3);
    expect(stageOfDedupKey(`reminder:${id}:0:user-1:email`)).toBe(0);
    expect(stageOfDedupKey(`reminder:${id}:3:user-1:email`)).toBe(3);
    expect(stageOfDedupKey(`announcement:${id}:user-1:email`)).toBeNull();
  });
});
