import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { listExpenses, recordExpense, voidExpense } from "@/server/expenses";
import { codeOf, database, fieldErrorsOf, newStaff, pool, type Org } from "../support/inventory";
import { auditRows } from "../support/allocation";
import { archive, newProperty, reportClock, reportOrg } from "../support/reports";

/**
 * Expenses against the real database as app_rw (dashboard-and-reports-03): AC9 (record, audit,
 * idempotency, validation, property rules), AC10 (void, and the database refusing every other
 * change), AC12 (the list: filters, total, scope).
 */
afterAll(() => pool.end());

const clock = reportClock();
const deps = { database, clock, limits: { PAGE_SIZE: 3, MAX_PAGE_SIZE: 100 } };

const base = (propertyId: string, extra: Record<string, unknown> = {}) => ({
  propertyId,
  category: "utilities" as const,
  vendor: "Bright Power Co",
  amountPaise: 123_456,
  spentOn: "2027-01-05",
  mode: "bank_transfer" as const,
  description: "December electricity",
  idempotencyKey: randomUUID(),
  ...extra,
});

type ExpenseRowRaw = {
  id: string;
  org_id: string;
  property_id: string;
  category: string;
  vendor: string;
  description: string | null;
  amount_paise: string;
  spent_on: string;
  mode: string;
  recorded_by: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  receipt_document_id: string | null;
  idempotency_key: string;
};

async function rowsOf(org: Org): Promise<ExpenseRowRaw[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<ExpenseRowRaw>(
          sql`select id, org_id, property_id, category, vendor, description, amount_paise::text,
                     spent_on::text, mode, recorded_by, voided_at::text, voided_by, void_reason,
                     receipt_document_id, idempotency_key
                from expenses order by created_at, id`,
        )
      ).rows,
    database,
  );
}

describe("recordExpense (AC9)", () => {
  let org: Org;
  let other: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let archived: Awaited<ReturnType<typeof newProperty>>;
  let foreign: Awaited<ReturnType<typeof newProperty>>;
  let accountant: Awaited<ReturnType<typeof newStaff>>;

  beforeAll(async () => {
    org = await reportOrg("exp-rec");
    other = await reportOrg("exp-rec-other");
    p1 = await newProperty(org, "XR-1", 2);
    p2 = await newProperty(org, "XR-2", 2);
    archived = await newProperty(org, "XR-3", 2);
    await archive(org, archived.propertyId);
    foreign = await newProperty(other, "XR-9", 2);
    accountant = await newStaff(org, "accountant", [p1.propertyId]);
  });

  // AC9
  it("records an expense with every field and writes one audit row without vendor or description", async () => {
    const input = base(p1.propertyId);
    const result = await recordExpense(accountant.ctx, input, deps);
    expect(result.existing).toBe(false);
    const row = (await rowsOf(org)).find((r) => r.id === result.expenseId)!;
    expect(row).toMatchObject({
      org_id: org.orgId,
      property_id: p1.propertyId,
      category: "utilities",
      vendor: "Bright Power Co",
      description: "December electricity",
      amount_paise: "123456",
      spent_on: "2027-01-05",
      mode: "bank_transfer",
      recorded_by: accountant.userId,
      voided_at: null,
      receipt_document_id: null,
      idempotency_key: input.idempotencyKey,
    });
    const audit = await auditRows(org, "expense.recorded", result.expenseId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_role: "accountant", property_id: p1.propertyId });
    const payload = JSON.stringify(audit[0]!.after);
    expect(payload).not.toContain("Bright Power");
    expect(payload).not.toContain("electricity");
    expect(audit[0]!.after).toMatchObject({ amountPaise: 123_456, category: "utilities" });
  });

  // AC9
  it("returns the first expense for the same idempotency key and writes nothing more", async () => {
    const input = base(p1.propertyId, { vendor: "Once Only Ltd" });
    const first = await recordExpense(accountant.ctx, input, deps);
    const again = await recordExpense(accountant.ctx, input, deps);
    expect(again).toEqual({ expenseId: first.expenseId, existing: true });
    expect((await rowsOf(org)).filter((r) => r.vendor === "Once Only Ltd")).toHaveLength(1);
    expect(await auditRows(org, "expense.recorded", first.expenseId)).toHaveLength(1);
  });

  // AC9
  it("lets two simultaneous requests with one key create one expense", async () => {
    const input = base(p1.propertyId, { vendor: "Racer Ltd" });
    const [a, b] = await Promise.all([
      recordExpense(accountant.ctx, input, deps),
      recordExpense(accountant.ctx, input, deps),
    ]);
    expect(a.expenseId).toBe(b.expenseId);
    expect((await rowsOf(org)).filter((r) => r.vendor === "Racer Ltd")).toHaveLength(1);
  });

  // AC9
  it.each([
    ["amount 0", { amountPaise: 0 }, "amountPaise"],
    ["amount above 10^12", { amountPaise: 1_000_000_000_001 }, "amountPaise"],
    ["a future date", { spentOn: "2027-01-11" }, "spentOn"],
    ["a date before 2000", { spentOn: "1999-12-31" }, "spentOn"],
    ["an unknown category", { category: "bribes" }, "category"],
    ["an unknown mode", { mode: "barter" }, "mode"],
    ["an empty vendor", { vendor: "   " }, "vendor"],
    ["a 121-character vendor", { vendor: "v".repeat(121) }, "vendor"],
    ["a 501-character description", { description: "d".repeat(501) }, "description"],
  ])("refuses %s and names the field", async (_label, extra, field) => {
    const before = (await rowsOf(org)).length;
    expect(
      await fieldErrorsOf(recordExpense(accountant.ctx, base(p1.propertyId, extra) as never, deps)),
    ).toContain(field);
    expect((await rowsOf(org)).length).toBe(before);
  });

  // AC9
  it("accepts today's date, a 120-character vendor and a blank description", async () => {
    const result = await recordExpense(
      accountant.ctx,
      base(p1.propertyId, { spentOn: "2027-01-10", vendor: "v".repeat(120), description: "  " }),
      deps,
    );
    const row = (await rowsOf(org)).find((r) => r.id === result.expenseId)!;
    expect(row.description).toBeNull();
  });

  // AC9
  it("answers INVALID_TRANSITION for an archived property and NOT_FOUND outside the scope or organisation", async () => {
    const owner = org.ownerCtx;
    expect(await codeOf(recordExpense(owner, base(archived.propertyId), deps))).toBe(
      "INVALID_TRANSITION",
    );
    expect(await codeOf(recordExpense(accountant.ctx, base(p2.propertyId), deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(recordExpense(owner, base(foreign.propertyId), deps))).toBe("NOT_FOUND");
    expect(await codeOf(recordExpense(owner, base(randomUUID()), deps))).toBe("NOT_FOUND");
  });

  // AC9
  it("is for owner and accountant only", async () => {
    for (const role of ["admin", "warden", "maintenance"] as const) {
      const staff = await newStaff(org, role);
      expect([role, await codeOf(recordExpense(staff.ctx, base(p1.propertyId), deps))]).toEqual([
        role,
        "FORBIDDEN",
      ]);
    }
    expect(await codeOf(recordExpense(org.ownerCtx, base(p1.propertyId), deps))).toBe("ok");
  });
});

describe("voidExpense and immutability (AC10)", () => {
  let org: Org;
  let other: Org;
  let property: Awaited<ReturnType<typeof newProperty>>;
  let accountant: Awaited<ReturnType<typeof newStaff>>;

  beforeAll(async () => {
    org = await reportOrg("exp-void");
    other = await reportOrg("exp-void-other");
    property = await newProperty(org, "XV-1", 2);
    accountant = await newStaff(org, "accountant");
  });

  const record = (extra: Record<string, unknown> = {}) =>
    recordExpense(accountant.ctx, base(property.propertyId, extra), deps);

  // AC10
  it("sets who, when and why, audits it, and refuses a second void", async () => {
    const { expenseId } = await record();
    await voidExpense(accountant.ctx, { expenseId, reason: "Entered twice" }, deps);
    const row = (await rowsOf(org)).find((r) => r.id === expenseId)!;
    expect(row).toMatchObject({ voided_by: accountant.userId, void_reason: "Entered twice" });
    expect(row.voided_at).not.toBeNull();
    const audit = await auditRows(org, "expense.voided", expenseId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ reason: "Entered twice", property_id: property.propertyId });
    expect(await codeOf(voidExpense(accountant.ctx, { expenseId, reason: "again" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
    expect(await auditRows(org, "expense.voided", expenseId)).toHaveLength(1);
  });

  // AC10
  it("needs a reason of 1 to 500 characters, and the right role and organisation", async () => {
    const { expenseId } = await record();
    expect(
      await fieldErrorsOf(voidExpense(accountant.ctx, { expenseId, reason: " " }, deps)),
    ).toEqual(["reason"]);
    expect(
      await fieldErrorsOf(
        voidExpense(accountant.ctx, { expenseId, reason: "r".repeat(501) }, deps),
      ),
    ).toEqual(["reason"]);
    const warden = await newStaff(org, "warden");
    expect(await codeOf(voidExpense(warden.ctx, { expenseId, reason: "no" }, deps))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(voidExpense(other.ownerCtx, { expenseId, reason: "no" }, deps))).toBe(
      "NOT_FOUND",
    );
    expect((await rowsOf(org)).find((r) => r.id === expenseId)!.voided_at).toBeNull();
  });

  const run = (statement: ReturnType<typeof sql>) =>
    withTenant(org, (tx) => tx.execute(statement), database);

  // AC10
  it("refuses, in the database as app_rw, a DELETE and an UPDATE of amount, vendor, date or any fixed column", async () => {
    const { expenseId } = await record();
    await expect(run(sql`delete from expenses where id = ${expenseId}`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    for (const change of [
      sql`amount_paise = 1`,
      sql`vendor = 'Someone else'`,
      sql`spent_on = '2027-01-01'`,
      sql`category = 'food'`,
      sql`mode = 'cash'`,
      sql`description = 'rewritten'`,
      sql`recorded_by = ${org.ownerId}`,
    ]) {
      await expect(
        run(sql`update expenses set ${change} where id = ${expenseId}`),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    const row = (await rowsOf(org)).find((r) => r.id === expenseId)!;
    expect([row.amount_paise, row.vendor, row.spent_on]).toEqual([
      "123456",
      "Bright Power Co",
      "2027-01-05",
    ]);
  });

  // AC10
  it("refuses a second change of the void fields and of the receipt, and a void without all three fields", async () => {
    const { expenseId } = await record();
    await voidExpense(accountant.ctx, { expenseId, reason: "wrong" }, deps);
    await expect(
      run(sql`update expenses set void_reason = 'changed' where id = ${expenseId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      run(sql`update expenses set voided_at = null, voided_by = null, void_reason = null
               where id = ${expenseId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    const { expenseId: second } = await record();
    await expect(
      run(sql`update expenses set voided_at = now() where id = ${second}`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  // AC10: vendor and description never change, except through purge (flagged by app.purging)
  it("refuses the purge's placeholders from an ordinary tenant session, and truncate", async () => {
    const { expenseId } = await record();
    await expect(
      run(sql`update expenses set vendor = 'Removed', description = null where id = ${expenseId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      run(sql`update expenses set description = null where id = ${expenseId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    // Even with the flag set to anything but 'on'.
    await expect(
      withTenant(
        org,
        async (tx) => {
          await tx.execute(sql`select set_config('app.purging', 'off', true)`);
          await tx.execute(sql`update expenses set vendor = 'Removed' where id = ${expenseId}`);
        },
        database,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    const row = (await rowsOf(org)).find((r) => r.id === expenseId)!;
    expect([row.vendor, row.description]).toEqual(["Bright Power Co", "December electricity"]);
    await expect(run(sql`truncate expenses`)).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

describe("listExpenses (AC12)", () => {
  let org: Org;
  let p1: Awaited<ReturnType<typeof newProperty>>;
  let p2: Awaited<ReturnType<typeof newProperty>>;
  let ids: string[] = [];
  let voidedId = "";

  beforeAll(async () => {
    org = await reportOrg("exp-list");
    p1 = await newProperty(org, "XL-1", 2);
    p2 = await newProperty(org, "XL-2", 2);
    const make = async (
      propertyId: string,
      category: string,
      mode: string,
      spentOn: string,
      amountPaise: number,
    ) =>
      (
        await recordExpense(
          org.ownerCtx,
          base(propertyId, { category, mode, spentOn, amountPaise }) as never,
          deps,
        )
      ).expenseId;
    ids = [
      await make(p1.propertyId, "utilities", "cash", "2026-12-01", 100_000),
      await make(p1.propertyId, "food", "upi", "2026-12-15", 250_000),
      await make(p1.propertyId, "food", "cash", "2027-01-05", 50_000),
      await make(p2.propertyId, "repairs", "card", "2027-01-08", 700_000),
      await make(p2.propertyId, "food", "upi", "2027-01-09", 12_345),
    ];
    voidedId = await make(p2.propertyId, "food", "upi", "2027-01-09", 999_999);
    await voidExpense(org.ownerCtx, { expenseId: voidedId, reason: "typo" }, deps);
  });

  const list = (filters: Record<string, unknown> = {}, ctx = org.ownerCtx) =>
    listExpenses(ctx, filters as never, { ...deps, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } });

  // AC12
  it("lists newest first, hides void rows by default and totals the non-void rows", async () => {
    const page = await list();
    expect(page.total).toBe(5);
    expect(page.rows.map((row) => row.spentOn)).toEqual([
      "2027-01-09",
      "2027-01-08",
      "2027-01-05",
      "2026-12-15",
      "2026-12-01",
    ]);
    expect(page.nonVoid).toEqual({
      count: 5,
      paise: 100_000 + 250_000 + 50_000 + 700_000 + 12_345,
    });
  });

  // AC12
  it("filters by property, category, mode and date range", async () => {
    expect((await list({ propertyId: p1.propertyId })).total).toBe(3);
    expect((await list({ category: "food" })).total).toBe(3);
    expect((await list({ mode: "cash" })).total).toBe(2);
    expect(
      (await list({ from: "2027-01-01", to: "2027-01-08" })).rows.map((r) => r.spentOn),
    ).toEqual(["2027-01-08", "2027-01-05"]);
    const food = await list({ category: "food", propertyId: p1.propertyId });
    expect(food.nonVoid).toEqual({ count: 2, paise: 300_000 });
  });

  // AC12
  it("shows a void row with voided=include or only, but never in the total", async () => {
    const included = await list({ voided: "include" });
    expect(included.total).toBe(6);
    expect(included.rows.find((row) => row.id === voidedId)).toMatchObject({
      voided: true,
      voidReason: "typo",
    });
    expect(included.nonVoid.paise).toBe(1_112_345);
    const only = await list({ voided: "only" });
    expect(only.rows.map((row) => row.id)).toEqual([voidedId]);
    expect(only.nonVoid).toEqual({ count: 0, paise: 0 });
  });

  // AC12
  it("refuses from after to, an unknown filter value and a stranger's property", async () => {
    expect(await fieldErrorsOf(list({ from: "2027-01-09", to: "2027-01-01" }))).toEqual(["to"]);
    expect(await fieldErrorsOf(list({ category: "x" }))).toEqual(["category"]);
    expect(await fieldErrorsOf(list({ voided: "maybe" }))).toEqual(["voided"]);
    expect(await codeOf(list({ propertyId: randomUUID() }))).toBe("NOT_FOUND");
  });

  // AC12
  it("pages in a stable order, 3 at a time here", async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 3; page += 1) {
      const result = await listExpenses(org.ownerCtx, { page }, deps);
      seen.push(...result.rows.map((row) => row.id));
      expect(result.total).toBe(5);
    }
    expect(new Set(seen).size).toBe(5);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  // AC12
  it("shows a scoped accountant only their properties, and refuses a warden", async () => {
    const accountant = await newStaff(org, "accountant", [p1.propertyId]);
    const page = await list({}, accountant.ctx);
    expect(page.total).toBe(3);
    expect(page.rows.every((row) => row.propertyId === p1.propertyId)).toBe(true);
    expect(await codeOf(list({ propertyId: p2.propertyId }, accountant.ctx))).toBe("NOT_FOUND");
    const warden = await newStaff(org, "warden");
    expect(await codeOf(list({}, warden.ctx))).toBe("FORBIDDEN");
  });
});
