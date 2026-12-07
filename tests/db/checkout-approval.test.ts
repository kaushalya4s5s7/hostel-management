import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  approveSettlement,
  confirmExit,
  disputeSettlement,
  prepareSettlement,
  returnSettlement,
  settlementForStay,
  submitSettlement,
} from "@/server/settlement";
import { newPortalResident } from "../support/allocation";
import { codeOf, database, newStaff, pool } from "../support/inventory";
import { adhoc, duesOf } from "../support/payments";
import {
  assertSettlementInvariants,
  at,
  auditRows,
  deductionsOf,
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
 * Submit, dispute, return and approve (checkout-and-settlement-04): AC11 (submit rules, frozen
 * deductions, dispute route, return), AC12 (maker-checker at the 25,000 threshold,
 * `SETTLEMENT_CHANGED`, set-once figures) and AC13 (the ledger postings at approval).
 */
afterAll(() => pool.end());

const EXIT = "2027-02-01";
let site: SettleSite;
let accountant: Awaited<ReturnType<typeof newStaff>>;
beforeAll(async () => {
  site = await settleSite("appr");
  accountant = await newStaff(site.org, "accountant");
});

type LeaverOptions = Parameters<typeof leaver>[1];

/** A leaver whose exit is confirmed on 1 Feb (no credit: January was billed in full). */
async function exited(options: LeaverOptions = {}) {
  const l = await leaver(site, options);
  await confirmExit(
    site.warden.ctx,
    { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
    at(EXIT),
  );
  return l;
}

const prepare = (stayId: string, extra: Record<string, unknown> = {}, ctx = site.warden.ctx) =>
  prepareSettlement(
    ctx,
    { stayId, inspection: { items: ITEMS }, deductions: SAMPLE_DEDUCTIONS, ...extra },
    at(EXIT),
  );

async function pending(options: LeaverOptions = {}, extra: Record<string, unknown> = {}) {
  const l = await exited(options);
  await prepare(l.stayId, extra);
  const [row] = await settlementsOfStay(site.org, l.stayId);
  await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
  return { ...l, settlementId: row!.id };
}

const approve = (
  ctx: Parameters<typeof approveSettlement>[0],
  settlementId: string,
  expectedRefundablePaise: number,
) => approveSettlement(ctx, { settlementId, expectedRefundablePaise }, at(EXIT));

const statusOf = async (stayId: string) => (await settlementsOfStay(site.org, stayId))[0]!.status;

describe("submit (AC11)", () => {
  // AC11
  it("refuses before the exit and without an inspection, then submits after the exit", async () => {
    const l = await leaver(site);
    await prepare(l.stayId);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    expect(
      await codeOf(submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT))),
    ).toBe("EXIT_NOT_CONFIRMED");

    await confirmExit(
      site.warden.ctx,
      { stayId: l.stayId, keysReturned: true, idempotencyKey: key() },
      at(EXIT),
    );
    await prepare(l.stayId, { inspection: { items: [] } });
    expect(
      await codeOf(submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT))),
    ).toBe("VALIDATION_FAILED");

    await prepare(l.stayId);
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    expect(await statusOf(l.stayId)).toBe("pending_approval");
    expect((await settlementsOfStay(site.org, l.stayId))[0]).toMatchObject({
      submitted_by: site.warden.userId,
      submitted_role: "warden",
    });
    expect(await auditRows(site.org, "settlement.submitted", row!.id)).toHaveLength(1);
  });

  // AC11
  it("notifies the resident once and freezes the deductions against the database", async () => {
    const portal = await newPortalResident(site.org, "Notified");
    const l = await exited({ residentId: portal.residentId });
    await prepare(l.stayId);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    expect(await notificationCount(site.org, `settlement:${row!.id}:submitted:1`)).toBe(1);

    const deductions = await deductionsOf(site.org, row!.id);
    expect(deductions).toHaveLength(2);
    const bypass = (statement: ReturnType<typeof sql>) =>
      withTenant(site.org, (tx) => tx.execute(statement), database);
    await expect(
      bypass(sql`insert into settlement_deductions (org_id, settlement_id, category, description, amount_paise, position)
                 values (${site.org.orgId}, ${row!.id}, 'damage', 'x', 100, 9)`),
    ).rejects.toThrow();
    await expect(
      bypass(
        sql`update settlement_deductions set amount_paise = 1 where settlement_id = ${row!.id}`,
      ),
    ).rejects.toThrow();
    await expect(
      bypass(sql`delete from settlement_deductions where settlement_id = ${row!.id}`),
    ).rejects.toThrow();
    expect(await deductionsOf(site.org, row!.id)).toEqual(deductions);
  });
});

describe("dispute and return (AC11)", () => {
  // AC11
  it("a resident disputes; approval is blocked until staff answer and resubmit", async () => {
    const portal = await newPortalResident(site.org, "Disputer");
    const { stayId, settlementId } = await pending({ residentId: portal.residentId });
    expect(
      await codeOf(disputeSettlement(site.org.ownerCtx, { settlementId, reason: "No" }, at(EXIT))),
    ).toBe("FORBIDDEN");
    await disputeSettlement(portal.ctx, { settlementId, reason: "The chair was old" }, at(EXIT));
    expect(await statusOf(stayId)).toBe("disputed");
    expect(await auditRows(site.org, "settlement.disputed", settlementId)).toHaveLength(1);
    expect(await codeOf(approve(accountant.ctx, settlementId, 800_000))).toBe("INVALID_TRANSITION");

    expect(await codeOf(prepare(stayId))).toBe("VALIDATION_FAILED");
    await prepare(stayId, { disputeResponse: "It was new in 2026" });
    expect(await statusOf(stayId)).toBe("draft");
    await submitSettlement(site.warden.ctx, { settlementId }, at(EXIT));
    expect(await notificationCount(site.org, `settlement:${settlementId}:submitted:2`)).toBe(1);
  });

  // AC11
  it("a resident can't dispute a draft or an approved settlement", async () => {
    const portal = await newPortalResident(site.org, "Early");
    const l = await exited({ residentId: portal.residentId });
    await prepare(l.stayId);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    expect(
      await codeOf(disputeSettlement(portal.ctx, { settlementId: row!.id, reason: "x" }, at(EXIT))),
    ).toBe("INVALID_TRANSITION");
    await submitSettlement(site.warden.ctx, { settlementId: row!.id }, at(EXIT));
    await approve(site.org.ownerCtx, row!.id, 800_000);
    expect(
      await codeOf(disputeSettlement(portal.ctx, { settlementId: row!.id, reason: "x" }, at(EXIT))),
    ).toBe("INVALID_TRANSITION");
  });

  // AC11
  it("an accountant returns it and it is editable again", async () => {
    const { stayId, settlementId } = await pending();
    await returnSettlement(accountant.ctx, { settlementId, reason: "Check the chair" }, at(EXIT));
    expect(await statusOf(stayId)).toBe("returned");
    expect(await auditRows(site.org, "settlement.returned", settlementId)).toHaveLength(1);
    await prepare(stayId, { deductions: [SAMPLE_DEDUCTIONS[1]] });
    expect(await statusOf(stayId)).toBe("draft");
    expect(
      await codeOf(returnSettlement(accountant.ctx, { settlementId, reason: "again" }, at(EXIT))),
    ).toBe("INVALID_TRANSITION");
  });
});

describe("maker-checker (AC12)", () => {
  // AC12
  it("below the threshold the owner who submitted may approve; twice is INVALID_TRANSITION", async () => {
    const l = await exited();
    await prepare(l.stayId, {}, site.org.ownerCtx);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    await submitSettlement(site.org.ownerCtx, { settlementId: row!.id }, at(EXIT));
    const done = await approve(site.org.ownerCtx, row!.id, 800_000);
    expect(done).toMatchObject({ status: "approved", refundablePaise: 800_000 });
    expect(await codeOf(approve(site.org.ownerCtx, row!.id, 800_000))).toBe("INVALID_TRANSITION");
  });

  // AC12
  it("at 30,000 a warden can't approve, the submitting owner can't, an accountant can", async () => {
    const l = await exited({ deposit: 30_000 + 2_000 });
    await prepare(l.stayId, {}, site.org.ownerCtx);
    const [row] = await settlementsOfStay(site.org, l.stayId);
    await submitSettlement(site.org.ownerCtx, { settlementId: row!.id }, at(EXIT));
    expect(await codeOf(approve(site.warden.ctx, row!.id, 3_000_000))).toBe("FORBIDDEN");
    expect(await codeOf(approve(site.org.ownerCtx, row!.id, 3_000_000))).toBe(
      "SELF_APPROVAL_NOT_ALLOWED",
    );
    expect(await statusOf(l.stayId)).toBe("pending_approval");
    await approve(accountant.ctx, row!.id, 3_000_000);
    expect(await statusOf(l.stayId)).toBe("approved");
  });

  // AC12
  it("a payment after the page loaded is SETTLEMENT_CHANGED; approving with the new figure works", async () => {
    const { stayId, residentId, settlementId } = await pending();
    await adhoc(site, residentId, 1_000, "2027-01-20", "2027-01-10");
    expect(await codeOf(approve(accountant.ctx, settlementId, 800_000))).toBe("SETTLEMENT_CHANGED");
    expect(await statusOf(stayId)).toBe("pending_approval");
    expect(await ledgerOfSettlement(site.org, settlementId)).toEqual({});
    await approve(accountant.ctx, settlementId, 700_000);
    expect(await statusOf(stayId)).toBe("approved");
  });

  // AC12
  it("stores the figures once: changing one or the approver as app_rw fails", async () => {
    const { stayId, settlementId } = await pending();
    await approve(accountant.ctx, settlementId, 800_000);
    expect((await settlementsOfStay(site.org, stayId))[0]).toMatchObject({
      deposit_held_paise: "1000000",
      deductions_paise: "200000",
      dues_offset_paise: "0",
      credit_due_paise: "0",
      refundable_paise: "800000",
      remaining_dues_paise: "0",
      approved_by: accountant.userId,
    });
    for (const change of [
      sql`refundable_paise = 1`,
      sql`deductions_paise = 1`,
      sql`approved_by = ${site.warden.userId}`,
    ]) {
      await expect(
        withTenant(
          site.org,
          (tx) => tx.execute(sql`update settlements set ${change} where id = ${settlementId}`),
          database,
        ),
      ).rejects.toThrow();
    }
    expect((await settlementForStay(site.org.ownerCtx, { stayId }, at(EXIT)))!.figures.R).toBe(
      800_000,
    );
  });
});

describe("ledger at approval (AC13)", () => {
  // AC13
  it("3,000 unpaid rent: one settlement transaction, dues 0, deposit held 5,000", async () => {
    const { residentId, settlementId } = await pending({ unpaidRupees: 3_000 });
    const done = await approve(accountant.ctx, settlementId, 500_000);
    expect(done.refundablePaise).toBe(500_000);
    expect(await ledgerOfSettlement(site.org, settlementId)).toEqual({
      deposit_liability: 500_000,
      revenue_deductions: -200_000,
      receivable: -300_000,
    });
    expect(await duesOf(site.org, residentId)).toBe(0);
    expect(await auditRows(site.org, "settlement.approved", settlementId)).toHaveLength(1);
    await assertSettlementInvariants(site.org);
  });

  // AC13
  it("R = 0 ends closed", async () => {
    const { stayId, settlementId } = await pending({ unpaidRupees: 12_000 });
    const done = await approve(accountant.ctx, settlementId, 0);
    expect(done.status).toBe("closed");
    expect((await settlementsOfStay(site.org, stayId))[0]).toMatchObject({
      status: "closed",
      remaining_dues_paise: "400000",
    });
    await assertSettlementInvariants(site.org);
  });

  // AC13
  it("Q = O = 0 writes no ledger transaction and notifies the resident", async () => {
    const portal = await newPortalResident(site.org, "Clean");
    const { stayId, settlementId } = await pending(
      { residentId: portal.residentId },
      { deductions: [] },
    );
    const done = await approve(accountant.ctx, settlementId, 1_000_000);
    expect(done).toMatchObject({ status: "approved", ledgerTransactionId: null });
    expect((await settlementsOfStay(site.org, stayId))[0]!.ledger_transaction_id).toBeNull();
    expect(await notificationCount(site.org, `settlement:${settlementId}:approved`)).toBe(1);
    await assertSettlementInvariants(site.org);
  });
});
