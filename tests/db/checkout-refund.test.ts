import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  approveSettlement,
  confirmExit,
  prepareSettlement,
  recordRefund,
  returnSettlement,
  settlementForStay,
  submitSettlement,
} from "@/server/settlement";
import { newPortalResident } from "../support/allocation";
import { codeOf, database, newStaff, pool } from "../support/inventory";
import { duesOf } from "../support/payments";
import {
  assertSettlementInvariants,
  at,
  auditRows,
  ITEMS,
  key,
  ledgerOfSettlement,
  leaver,
  notificationCount,
  SAMPLE_DEDUCTIONS,
  settleSite,
  settlementsOfStay,
  type SettleSite,
} from "../support/settlement";

/**
 * The refund (checkout-and-settlement-05): AC14 in full (recorded once, a retry returns it, a
 * duplicate is refused, never more than refundable, five concurrent calls leave one) with the
 * PRD sample from notice to refund, and AC15 (the invariants after every scenario).
 */
afterAll(() => pool.end());

const EXIT = "2027-02-01";
let site: SettleSite;
let accountant: Awaited<ReturnType<typeof newStaff>>;
beforeAll(async () => {
  site = await settleSite("refund");
  accountant = await newStaff(site.org, "accountant");
});

type LeaverOptions = Parameters<typeof leaver>[1];

async function approved(options: LeaverOptions = {}, deductions = SAMPLE_DEDUCTIONS) {
  const l = await leaver(site, options);
  await confirmExit(
    site.warden.ctx,
    { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
    at(EXIT),
  );
  await prepareSettlement(
    site.warden.ctx,
    { stayId: l.stayId, inspection: { items: ITEMS }, deductions },
    at(EXIT),
  );
  const [row] = await settlementsOfStay(site.org, l.stayId);
  await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
  const figures = (await settlementForStay(site.org.ownerCtx, { stayId: l.stayId }, at(EXIT)))!
    .figures;
  await approveSettlement(
    accountant.ctx,
    { settlementId: row!.id, expectedRefundablePaise: figures.R },
    at(EXIT),
  );
  return { ...l, settlementId: row!.id, R: figures.R };
}

const refund = (settlementId: string, amountPaise: number, extra: Record<string, unknown> = {}) =>
  recordRefund(
    accountant.ctx,
    {
      settlementId,
      amountPaise,
      method: "bank_transfer",
      reference: "UTR123456",
      paidOn: EXIT,
      idempotencyKey: key(),
      ...extra,
    },
    at(EXIT),
  );

const refundRows = (settlementId: string) =>
  withTenant(
    site.org,
    async (tx) =>
      (
        await tx.execute<{ id: string; amount_paise: string }>(
          sql`select id, amount_paise::text from refunds where settlement_id = ${settlementId}`,
        )
      ).rows,
    database,
  );

describe("recordRefund (AC14)", () => {
  // AC14
  it("8,000 by bank transfer: one refund, one ledger transaction, refunded, deposit held 0", async () => {
    const portal = await newPortalResident(site.org, "Refunded");
    const { settlementId, residentId, stayId } = await approved({ residentId: portal.residentId });
    const done = await refund(settlementId, 800_000);
    expect(done).toMatchObject({ settlementId, amountPaise: 800_000, existing: false });
    expect(await refundRows(settlementId)).toHaveLength(1);
    expect(await ledgerOfSettlement(site.org, settlementId, "refund")).toEqual({
      deposit_liability: 800_000,
      cash_clearing: -800_000,
    });
    expect((await settlementsOfStay(site.org, stayId))[0]!.status).toBe("refunded");
    expect(await auditRows(site.org, "refund.recorded", done.refundId)).toHaveLength(1);
    expect(await notificationCount(site.org, `settlement:${settlementId}:refunded`)).toBe(1);
    const held = await withTenant(
      site.org,
      async (tx) =>
        Number(
          (
            await tx.execute<{ s: string }>(
              sql`select coalesce(sum(amount_paise), 0)::text as s from ledger_entries
                   where account = 'deposit_liability' and resident_id = ${residentId}`,
            )
          ).rows[0]!.s,
        ),
      database,
    );
    expect(held).toBe(0);
    await assertSettlementInvariants(site.org);
  });

  // AC14
  it("a credit due is refunded with the deposit and dues end at 0", async () => {
    const { settlementId, residentId, R } = await approved({ payExtraPaise: 319_355 });
    expect(R).toBe(800_000 + 319_355);
    await refund(settlementId, R);
    expect(await ledgerOfSettlement(site.org, settlementId, "refund")).toEqual({
      deposit_liability: 800_000,
      receivable: 319_355,
      cash_clearing: -R,
    });
    expect(await duesOf(site.org, residentId)).toBe(0);
    await assertSettlementInvariants(site.org);
  });

  // AC14
  it("a retry with the same key returns the first refund; a new key is ALREADY_REFUNDED", async () => {
    const { settlementId } = await approved();
    const idempotencyKey = key();
    const first = await refund(settlementId, 800_000, { idempotencyKey });
    const again = await refund(settlementId, 800_000, { idempotencyKey });
    expect(again).toEqual({ ...first, existing: true });
    expect(await refundRows(settlementId)).toHaveLength(1);
    expect(await codeOf(refund(settlementId, 800_000))).toBe("ALREADY_REFUNDED");
    expect(await refundRows(settlementId)).toHaveLength(1);
    await assertSettlementInvariants(site.org);
  });

  // AC14
  it("refuses more than refundable, less than refundable, a missing reference and a future date", async () => {
    const { settlementId } = await approved();
    expect(await codeOf(refund(settlementId, 800_001))).toBe("REFUND_EXCEEDS_BALANCE");
    expect(await codeOf(refund(settlementId, 700_000))).toBe("VALIDATION_FAILED");
    expect(await codeOf(refund(settlementId, 800_000, { reference: undefined }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(refund(settlementId, 800_000, { paidOn: "2027-02-02" }))).toBe(
      "VALIDATION_FAILED",
    );
    // Cash needs no reference.
    await refund(settlementId, 800_000, { method: "cash", reference: undefined });
    expect(await refundRows(settlementId)).toHaveLength(1);
  });

  // AC14
  it("needs an approved settlement: draft, pending, returned and closed are NOT_APPROVED", async () => {
    const l = await leaver(site);
    await confirmExit(
      site.warden.ctx,
      { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
      at(EXIT),
    );
    await prepareSettlement(
      site.warden.ctx,
      { stayId: l.stayId, inspection: { items: ITEMS }, deductions: SAMPLE_DEDUCTIONS },
      at(EXIT),
    );
    const [row] = await settlementsOfStay(site.org, l.stayId);
    expect(await codeOf(refund(row!.id, 800_000))).toBe("NOT_APPROVED");
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    expect(await codeOf(refund(row!.id, 800_000))).toBe("NOT_APPROVED");
    await returnSettlement(accountant.ctx, { settlementId: row!.id, reason: "Again" }, at(EXIT));
    expect(await codeOf(refund(row!.id, 800_000))).toBe("NOT_APPROVED");

    const closed = await approved({ unpaidRupees: 12_000 });
    expect(await codeOf(refund(closed.settlementId, 1))).toBe("NOT_APPROVED");
    expect(await refundRows(row!.id)).toEqual([]);
  });

  // AC14
  it("five concurrent refunds with different keys leave exactly one refund and one transaction", async () => {
    const { settlementId } = await approved();
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => refund(settlementId, 800_000)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await refundRows(settlementId)).toHaveLength(1);
    const transactions = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute(
            sql`select id from ledger_transactions
                 where source_id = ${settlementId} and type = 'refund'`,
          )
        ).rows,
      database,
    );
    expect(transactions).toHaveLength(1);
    await assertSettlementInvariants(site.org);
  });

  // AC14
  it("as app_rw a second refund row fails, and updating or deleting a refund fails", async () => {
    const { settlementId } = await approved();
    const done = await refund(settlementId, 800_000);
    const [row] = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute<{ ledger_transaction_id: string }>(
            sql`select ledger_transaction_id from refunds where id = ${done.refundId}`,
          )
        ).rows,
      database,
    );
    await expect(
      withTenant(
        site.org,
        (tx) =>
          tx.execute(sql`insert into refunds (org_id, settlement_id, amount_paise, method, paid_on,
                    recorded_by, recorded_role, ledger_transaction_id, idempotency_key)
                  values (${site.org.orgId}, ${settlementId}, 1, 'cash', ${EXIT}, ${accountant.userId},
                    'accountant', ${row!.ledger_transaction_id}, ${key()})`),
        database,
      ),
    ).rejects.toThrow();
    for (const statement of [
      sql`update refunds set amount_paise = 1 where id = ${done.refundId}`,
      sql`delete from refunds where id = ${done.refundId}`,
    ]) {
      await expect(withTenant(site.org, (tx) => tx.execute(statement), database)).rejects.toThrow();
    }
    expect(await refundRows(settlementId)).toHaveLength(1);
  });

  // AC14
  it("the PRD sample from notice to refund: R = 8,000 at each step", async () => {
    const l = await leaver(site);
    const stay = { stayId: l.stayId };
    const figures = async () =>
      (await settlementForStay(site.org.ownerCtx, stay, at(EXIT)))?.figures.R;
    await confirmExit(
      site.warden.ctx,
      { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
      at(EXIT),
    );
    await prepareSettlement(
      site.warden.ctx,
      { stayId: l.stayId, inspection: { items: ITEMS }, deductions: SAMPLE_DEDUCTIONS },
      at(EXIT),
    );
    expect(await figures()).toBe(800_000);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    expect(await figures()).toBe(800_000);
    await approveSettlement(
      accountant.ctx,
      { settlementId: row!.id, expectedRefundablePaise: 800_000 },
      at(EXIT),
    );
    expect(await figures()).toBe(800_000);
    await refund(row!.id, 800_000);
    expect(await figures()).toBe(800_000);
    expect((await settlementsOfStay(site.org, l.stayId))[0]).toMatchObject({
      status: "refunded",
      refundable_paise: "800000",
    });
    await assertSettlementInvariants(site.org);
  });

  // AC14
  it("only owner and accountant record a refund; a warden is FORBIDDEN", async () => {
    const { settlementId } = await approved();
    expect(
      await codeOf(
        recordRefund(
          site.warden.ctx,
          {
            settlementId,
            amountPaise: 800_000,
            method: "cash",
            paidOn: EXIT,
            idempotencyKey: key(),
          },
          at(EXIT),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await refundRows(settlementId)).toEqual([]);
  });
});
