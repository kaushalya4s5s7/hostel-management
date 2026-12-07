import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createResident } from "@/server/residents/residents";
import { newBigOrg, newProperty } from "../support/allocation";
import { clockOn, invoicesOf, runCycle } from "../support/billing";
import {
  batchRow,
  committedBatch,
  csv,
  importDeps,
  rowsOf,
  validatedBatch,
} from "../support/imports";
import type { Deps } from "../support/imports";
import { database, next, pool, setSubscription, type Org } from "../support/inventory";
import { assertPaymentInvariants, duesOf } from "../support/payments";

/** Current occupancy, deposits held and advance credits (bulk-import-06, AC18, AC19). */
afterAll(() => pool.end());

const HEADER = [
  "Resident phone",
  "Bed code",
  "Moved in",
  "Monthly rate",
  "Billing cycle",
  "Deposit agreed",
  "Deposit already paid",
];
const SETTINGS = { cutoverDate: "2027-01-01", source: "Old register", note: "Migrated Jan 2027" };

let deps: Deps;
let org: Org;
let propertyId: string;
let codes: string[] = [];

async function resident(name: string): Promise<{ phone: string; id: string }> {
  const phone = String(9_800_000_000 + next());
  const made = await createResident(
    org.ownerCtx,
    { fullName: `${name} ${phone}`, phone },
    { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
  );
  return { phone, id: (made as unknown as { residentId: string }).residentId };
}

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-occ");
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  const property = await newProperty(org, "OCC", 5);
  propertyId = property.propertyId;
  codes = await withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ code: string }>(
          sql`select code from beds where property_id = ${propertyId} order by code`,
        )
      ).rows.map((r) => r.code),
    database,
  );
});

describe("current occupancy (AC18, AC19)", () => {
  // AC18, AC19
  it("checks residents in from the cutover, holds the deposit, and records a credit", async () => {
    const a = await resident("Occ A");
    const b = await resident("Occ B");
    const c = await resident("Occ C");
    const d = await resident("Occ D");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "occupancy",
      propertyId,
      bytes: csv(HEADER, [
        [a.phone, codes[0]!, "2026-06-10", "8000", "monthly", "10000", "10000"],
        [b.phone, codes[1]!, "2026-07-01", "7000", "", "0", "0"],
        [c.phone, codes[2]!, "2026-07-01", "7000", "", "5000", "6000"],
        [d.phone, codes[3]!, "2027-02-01", "7000", "", "0", "0"],
        [a.phone, codes[4]!, "2026-07-01", "7000", "", "0", "0"],
      ]),
      settings: SETTINGS,
    });
    const rows = await rowsOf(org.orgId, id);
    expect(rows.map((r) => [r.outcome, r.errors.map((e) => e.code)])).toEqual([
      ["valid", []],
      ["valid", []],
      ["invalid", ["DEPOSIT_ABOVE_AGREED"]],
      ["invalid", ["OUT_OF_RANGE"]],
      ["invalid", ["DUPLICATE_IN_FILE"]],
    ]);
    const validated = await batchRow(org.orgId, id);
    expect([validated.control_count, validated.control_total_paise]).toEqual([2, "1000000"]);
    const done = await committedBatch(org.ownerCtx, deps, id, { count: 2, totalPaise: 1_000_000 });
    expect(done.status).toBe("committed");

    // AC18: stays are active from the moved-in date and bill from the cutover.
    const stays = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ resident_id: string; start: string; billing_start: string }>(sql`
            select resident_id, lower(period)::text as start, billing_start::text
              from stays where kind = 'stay' and status = 'active'`)
        ).rows,
      database,
    );
    expect(stays.find((s) => s.resident_id === a.id)).toMatchObject({
      start: "2026-06-10",
      billing_start: "2027-01-01",
    });
    const depositInvoices = (await invoicesOf(org, a.id)).filter((i) => i.kind === "deposit");
    expect(depositInvoices).toHaveLength(1);

    await runCycle(org, org.ownerCtx, propertyId, "2027-01-01", clockOn("2027-01-01"));
    const afterRun = await invoicesOf(org, a.id);
    expect(afterRun.filter((i) => i.kind === "deposit")).toHaveLength(1);
    const cycle = afterRun.filter((i) => i.kind === "cycle");
    expect(cycle).toHaveLength(1);
    expect(cycle[0]!.total_paise).toBe("800000");
    // B has no deposit paid: the cycle run issues the deposit as usual? Agreed 0, so none.
    expect((await invoicesOf(org, b.id)).filter((i) => i.kind === "deposit")).toHaveLength(0);

    // AC19: the deposit is held, nothing is due on it, through an opening payment.
    const method = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ method: string; n: number }>(sql`
            select method, count(*)::int as n from payments
             where resident_id = ${a.id} group by method`)
        ).rows,
      database,
    );
    expect(method).toEqual([{ method: "opening_balance", n: 1 }]);
    const held = await withTenant(
      org,
      async (tx) =>
        Number(
          (
            await tx.execute<{ s: string }>(sql`
              select coalesce(sum(amount_paise), 0)::text as s from ledger_entries
               where account = 'deposit_liability' and resident_id = ${a.id}`)
          ).rows[0]!.s,
        ),
      database,
    );
    expect(held).toBe(-1_000_000);
    // Only the January cycle invoice is due.
    expect(await duesOf(org, a.id)).toBe(800_000);
    await assertPaymentInvariants(org);
  });

  it("records a negative opening balance as an unallocated credit", async () => {
    const e = await resident("Occ E");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(["Resident phone", "Amount due"], [[e.phone, "-500"]]),
      settings: SETTINGS,
    });
    const validated = await batchRow(org.orgId, id);
    expect([validated.control_count, validated.control_total_paise]).toEqual([1, "-50000"]);
    const done = await committedBatch(org.ownerCtx, deps, id, { count: 1, totalPaise: -50_000 });
    expect(done.status).toBe("committed");
    expect(await duesOf(org, e.id)).toBe(-50_000);
    await assertPaymentInvariants(org);
  });
});
