import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createAdjustment, voidInvoice } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import { getOwnStatement } from "@/server/payments/portal";
import { reversePayment } from "@/server/payments/reverse";
import { residentStatement } from "@/server/payments/statement";
import { runJobs } from "@/server/jobs";
import { newPortalResident } from "../support/allocation";
import {
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  LIMITS,
  placeStay,
  runCycle,
} from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  adhoc,
  assertPaymentInvariants,
  duesOf,
  pay,
  payDeps,
  type PaySite,
} from "../support/payments";

/**
 * The resident statement (payments-and-ledger-02, AC10; F9.1, F9 AC "historical revisions are
 * visible"): one row per ledger transaction, oldest first, the running dues ending at Σ
 * `receivable`, deposit held apart from dues, a void and a reversal as rows of their own that
 * link to the rows they undo, paging with the balance carried, and nobody else's rows.
 */
afterAll(() => pool.end());

let site: PaySite;
let resident: Awaited<ReturnType<typeof newPortalResident>>;
let voidedNumber: string;
let reversedReceipt: string;

async function build() {
  const base = await billingSite("stmt", { beds: 4, graceDays: 5, lateFeeRupees: 200 });
  const staff = await newStaff(base.org, "accountant");
  site = { ...base, accountant: staff.ctx, accountantId: staff.userId };
  resident = await newPortalResident(site.org, "Statement");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2027-02-01",
    depositPaise: 1_800_000,
  });
  const clock = clockOn("2027-02-01");
  // A deposit invoice and a cycle invoice (with a late-fee job).
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-02-01", clock);
  const cycle = (await invoicesOf(site.org, resident.residentId)).find((i) => i.kind === "cycle")!;
  // A manual adjustment.
  await createAdjustment(
    site.org.ownerCtx,
    {
      invoiceId: cycle.id,
      lineKind: "fee",
      amountPaise: 50_000,
      reason: "Agreed",
      idempotencyKey: randomUUID(),
    } as never,
    payDeps("2027-02-02"),
  );
  // An invoice that is voided.
  const mistaken = await adhoc(site, resident.residentId, 300, "2027-02-20", "2027-02-03");
  voidedNumber = mistaken.number;
  await voidInvoice(
    site.org.ownerCtx,
    { invoiceId: mistaken.invoiceId, reason: "Wrong person", idempotencyKey: randomUUID() },
    payDeps("2027-02-03"),
  );
  // A payment, then one that is reversed.
  await pay(site, resident.residentId, 4000, { receivedOn: "2027-02-04" }, "2027-02-04");
  const doomed = await pay(
    site,
    resident.residentId,
    500,
    { receivedOn: "2027-02-04" },
    "2027-02-04",
  );
  reversedReceipt = doomed.receiptNumber;
  await reversePayment(
    site.accountant,
    { paymentId: doomed.paymentId, reason: "Cheque bounced" },
    payDeps("2027-02-05"),
  );
  // The late fee, because the cycle invoice is only partly paid.
  const late = clockOn("2027-02-01");
  late.set("2027-02-06T18:30:00.000Z");
  const job = await withTenant(
    site.org,
    async (tx) =>
      (
        await tx.execute<{ id: string }>(
          sql`select id from jobs where type = 'billing.late_fee' limit 1`,
        )
      ).rows[0]!,
    database,
  );
  await runJobs({
    budgetMs: 10_000,
    only: [job.id],
    orgId: site.org.orgId,
    clock: late,
    database,
    limits: LIMITS,
    services: { limits: LIMITS },
  });
  // An advance: far more than is due.
  await pay(site, resident.residentId, 30_000, { receivedOn: "2027-02-10" }, "2027-02-10");
}

afterAll(async () => {
  if (site) await assertPaymentInvariants(site.org);
});

describe("residentStatement (AC10)", () => {
  // AC10
  it("lists one row per ledger transaction, oldest first, with source labels and links", async () => {
    await build();
    const statement = await residentStatement(
      site.org.ownerCtx,
      { residentId: resident.residentId },
      { ...billDeps(), limits: { ...LIMITS, PAGE_SIZE: 100 } },
    );
    const count = await withTenant(
      site.org,
      async (tx) =>
        Number(
          (
            await tx.execute<{ n: string }>(
              sql`select count(*)::text as n from ledger_transactions where resident_id = ${resident.residentId}`,
            )
          ).rows[0]!.n,
        ),
      database,
    );
    expect(statement.rows).toHaveLength(count);
    expect(statement.total).toBe(count);
    for (let i = 1; i < statement.rows.length; i += 1) {
      expect(statement.rows[i - 1]!.at.getTime()).toBeLessThanOrEqual(
        statement.rows[i]!.at.getTime(),
      );
    }
    const labels = statement.rows.map((r) => r.description);
    expect(labels.some((l) => /Deposit invoice/.test(l))).toBe(true);
    expect(labels.some((l) => /Rent invoice/.test(l))).toBe(true);
    expect(labels.some((l) => /Correction/.test(l))).toBe(true);
    expect(labels.some((l) => /Late fee/.test(l))).toBe(true);
    expect(labels).toContain(`Void of ${voidedNumber}`);
    expect(labels.some((l) => /Payment RCT-000001 \(Cash\)/.test(l))).toBe(true);
    expect(labels).toContain(`Payment ${reversedReceipt} reversed`);
    expect(statement.rows.every((r) => r.link !== null)).toBe(true);
    // Running dues end at Σ receivable; a deposit is held, not owed.
    expect(statement.rows.at(-1)!.runningPaise).toBe(await duesOf(site.org, resident.residentId));
    expect(statement.duesPaise).toBe(statement.rows.at(-1)!.runningPaise);
    expect(statement.duesPaise).toBeLessThan(0);
    expect(statement.depositHeldPaise).toBe(1_800_000);
    // The void and the reversal link to rows they undo, which are unchanged.
    const byId = new Map(statement.rows.map((r) => [r.transactionId, r]));
    const undoing = statement.rows.filter((r) => r.type === "reversal");
    expect(undoing).toHaveLength(2);
    for (const row of undoing) {
      const original = byId.get(row.reversesTransactionId!)!;
      expect(original).toBeDefined();
      expect(original.changePaise).toBe(-row.changePaise);
    }
  });

  // AC10
  it("pages 3 at a time with the opening balance carried across pages", async () => {
    const deps = { ...billDeps(), limits: { ...LIMITS, PAGE_SIZE: 3 } };
    const first = await residentStatement(
      site.org.ownerCtx,
      { residentId: resident.residentId },
      deps,
    );
    expect(first.openingPaise).toBe(0);
    expect(first.rows).toHaveLength(3);
    let carried = first.rows.at(-1)!.runningPaise;
    const pages = Math.ceil(first.total / 3);
    expect(pages).toBeGreaterThan(2);
    for (let page = 2; page <= pages; page += 1) {
      const next = await residentStatement(
        site.org.ownerCtx,
        { residentId: resident.residentId, page },
        deps,
      );
      expect(next.openingPaise).toBe(carried);
      expect(next.rows[0]!.runningPaise - next.rows[0]!.changePaise).toBe(carried);
      carried = next.rows.at(-1)!.runningPaise;
    }
    expect(carried).toBe(first.duesPaise);
  });

  // AC10
  it("shows the resident the same rows on the portal; another resident's statement and a scope miss are NOT_FOUND", async () => {
    const deps = { ...billDeps(), limits: { ...LIMITS, PAGE_SIZE: 100 } };
    const staff = await residentStatement(
      site.org.ownerCtx,
      { residentId: resident.residentId },
      deps,
    );
    const own = await getOwnStatement(resident.ctx, {}, deps);
    expect(own.rows.map((r) => [r.transactionId, r.runningPaise])).toEqual(
      staff.rows.map((r) => [r.transactionId, r.runningPaise]),
    );
    const other = await newPortalResident(site.org, "Other");
    const otherOwn = await getOwnStatement(other.ctx, {}, deps);
    expect(otherOwn.rows).toEqual([]);
    expect(
      await codeOf(residentStatement(other.ctx, { residentId: resident.residentId }, deps)),
    ).toBe("FORBIDDEN");
    const outside = await newStaff(site.org, "accountant", []);
    expect(
      await codeOf(residentStatement(outside.ctx, { residentId: resident.residentId }, deps)),
    ).toBe("NOT_FOUND");
    const stranger = await billingSite("stmt-other", { beds: 1 });
    expect(
      await codeOf(
        residentStatement(stranger.org.ownerCtx, { residentId: resident.residentId }, deps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(residentStatement(site.org.ownerCtx, { residentId: randomUUID() }, deps)),
    ).toBe("NOT_FOUND");
  });
});
