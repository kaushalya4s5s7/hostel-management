import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { prepareSettlement, settlementForStay, withdrawNotice } from "@/server/settlement";
import { codeOf, database, fieldErrorsOf, pool } from "../support/inventory";
import { noticesOfStay } from "../support/checkout";
import {
  at,
  auditRows,
  deductionsOf,
  ITEMS,
  key,
  leaver,
  SAMPLE_DEDUCTIONS,
  settleSite,
  settlementsOfStay,
  type SettleSite,
} from "../support/settlement";

/**
 * Inspection, deductions and live figures (checkout-and-settlement-03): AC4 (withdrawing cancels a
 * draft and refuses a submitted settlement), AC8 (prepare, replace, limits, the shortfall
 * suggestion, concurrent prepares) and AC10 (figures from a real ledger).
 */
afterAll(() => pool.end());

const NOW = "2027-01-20";
let site: SettleSite;
beforeAll(async () => {
  site = await settleSite("prep");
});

const inspection = { items: ITEMS, notes: "Bed frame cracked" };
const prepare = (stayId: string, extra: Record<string, unknown> = {}) =>
  prepareSettlement(
    site.warden.ctx,
    { stayId, inspection, deductions: SAMPLE_DEDUCTIONS, ...extra },
    at(NOW),
  );

describe("prepareSettlement (AC8)", () => {
  // AC8
  it("creates one draft with the inspection and two ordered deductions, and replaces it", async () => {
    const { stayId } = await leaver(site);
    const first = await prepare(stayId);
    expect(first).toMatchObject({ status: "draft", deductionCount: 2, deductionsPaise: 200_000 });

    const [row] = await settlementsOfStay(site.org, stayId);
    expect(row).toMatchObject({ status: "draft", inspected_by: site.warden.userId });
    expect(row!.inspection_items).toHaveLength(3);
    expect(
      (await deductionsOf(site.org, row!.id)).map((d) => [d.category, d.amount_paise]),
    ).toEqual([
      ["damage", "150000"],
      ["cleaning", "50000"],
    ]);
    expect(await auditRows(site.org, "settlement.prepared", row!.id)).toHaveLength(1);

    // Preparing again replaces the draft: still one live settlement, one deduction.
    await prepare(stayId, { deductions: [SAMPLE_DEDUCTIONS[0]] });
    const after = await settlementsOfStay(site.org, stayId);
    expect(after).toHaveLength(1);
    expect(await deductionsOf(site.org, after[0]!.id)).toHaveLength(1);
    expect(await auditRows(site.org, "settlement.prepared", row!.id)).toHaveLength(2);
  });

  // AC8
  it("keeps one live settlement under two concurrent prepares", async () => {
    const { stayId } = await leaver(site);
    await Promise.all([prepare(stayId), prepare(stayId)]);
    const live = (await settlementsOfStay(site.org, stayId)).filter(
      (s) => s.status !== "cancelled",
    );
    expect(live).toHaveLength(1);
  });

  // AC8
  it("refuses deductions above the deposit, too many items, bad amounts and foreign evidence", async () => {
    const { stayId } = await leaver(site);
    expect(
      await codeOf(
        prepare(stayId, {
          deductions: [{ category: "damage", description: "Too much", amountPaise: 1_000_001 }],
        }),
      ),
    ).toBe("DEDUCTIONS_EXCEED_DEPOSIT");
    const many = Array.from({ length: 21 }, () => ({
      category: "cleaning",
      description: "x",
      amountPaise: 100,
    }));
    expect(await fieldErrorsOf(prepare(stayId, { deductions: many }))).toEqual(["deductions"]);
    const items = Array.from({ length: 31 }, () => ({ area: "a", condition: "ok" }));
    expect(await fieldErrorsOf(prepare(stayId, { inspection: { items } }))).toEqual(["inspection"]);
    expect(
      await fieldErrorsOf(
        prepare(stayId, { deductions: [{ category: "damage", description: "x", amountPaise: 0 }] }),
      ),
    ).toEqual(["deductions"]);
    expect(
      await fieldErrorsOf(
        prepare(stayId, { deductions: [{ category: "fire", description: "x", amountPaise: 1 }] }),
      ),
    ).toEqual(["deductions"]);
    expect(
      await codeOf(
        prepare(stayId, {
          deductions: [
            {
              category: "damage",
              description: "x",
              amountPaise: 100,
              evidenceDocumentId: crypto.randomUUID(),
            },
          ],
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(await settlementsOfStay(site.org, stayId)).toEqual([]);
  });

  // AC8
  it("suggests 2,903.23 for leaving 10 days before the computed exit date, without saving it", async () => {
    const { stayId } = await leaver(site);
    await prepare(stayId, { deductions: [] });
    const view = await settlementForStay(site.warden.ctx, { stayId }, at(NOW));
    expect(view!.shortfallSuggestionPaise).toBe(290_323);
    expect(view!.deductions).toEqual([]);
  });

  // AC8
  it("needs a notice and an editable settlement", async () => {
    const { stayId } = await leaver(site, { notice: false });
    expect(await codeOf(prepare(stayId))).toBe("INVALID_TRANSITION");
  });
});

describe("live figures (AC10)", () => {
  async function figures(stayId: string) {
    return (await settlementForStay(site.warden.ctx, { stayId }, at(NOW)))!.figures;
  }

  // AC10
  it("the PRD sample: deposit 10,000, deductions 1,500 + 500 leave 8,000", async () => {
    const { stayId } = await leaver(site);
    await prepare(stayId);
    expect(await figures(stayId)).toEqual({
      H: 1_000_000,
      D: 0,
      Q: 200_000,
      O: 0,
      C: 0,
      R: 800_000,
      U: 0,
    });
  });

  // AC10
  it("3,000 of unpaid rent is offset against the deposit", async () => {
    const { stayId } = await leaver(site, { unpaidRupees: 3_000 });
    await prepare(stayId);
    expect(await figures(stayId)).toMatchObject({ D: 300_000, O: 300_000, R: 500_000, U: 0 });
  });

  // AC10
  it("12,000 of unpaid dues leave R 0 and 4,000 still owed", async () => {
    const { stayId } = await leaver(site, { unpaidRupees: 12_000 });
    await prepare(stayId);
    expect(await figures(stayId)).toMatchObject({ O: 800_000, R: 0, U: 400_000 });
  });

  // AC10
  it("a stay credit (dues of -3,193.55) is credit due and refunded with the deposit", async () => {
    const { stayId } = await leaver(site, { payExtraPaise: 319_355 });
    await prepare(stayId);
    expect(await figures(stayId)).toMatchObject({ D: -319_355, C: 319_355, R: 800_000 + 319_355 });
  });
});

describe("withdrawing a notice (AC4)", () => {
  async function withdraw(stayId: string) {
    const [notice] = await noticesOfStay(site.org, stayId);
    return withdrawNotice(site.org.ownerCtx, { noticeId: notice!.id, reason: "Staying" }, at(NOW));
  }

  // AC4
  it("cancels a draft settlement of the stay", async () => {
    const { stayId } = await leaver(site);
    await prepare(stayId);
    await withdraw(stayId);
    expect((await settlementsOfStay(site.org, stayId))[0]).toMatchObject({ status: "cancelled" });
    // A new notice gets a new draft: the cancelled one no longer counts as live.
    expect(await settlementForStay(site.warden.ctx, { stayId }, at(NOW))).toBeNull();
  });

  // AC4
  it("refuses a submitted settlement and leaves everything as it was", async () => {
    const { stayId } = await leaver(site);
    await prepare(stayId);
    const [row] = await settlementsOfStay(site.org, stayId);
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update settlements set status = 'pending_approval' where id = ${row!.id}`),
      database,
    );
    expect(await codeOf(withdraw(stayId))).toBe("INVALID_TRANSITION");
    expect((await noticesOfStay(site.org, stayId))[0]).toMatchObject({ status: "active" });
    expect((await settlementsOfStay(site.org, stayId))[0]).toMatchObject({
      status: "pending_approval",
    });
    void key;
  });
});
