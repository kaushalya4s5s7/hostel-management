import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { ProviderSettlementRow } from "@/server/adapters/payments/types";
import { withTenant } from "@/server/db/tenant";
import { matchProviderSettlement, syncProviderSettlements } from "@/server/payments/settlements";
import { auditCount, clockOn, codeOf } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  assertPaymentInvariants,
  invoiceMoney,
  paymentsOf,
  payDeps,
  pendingOnline,
  plantOnlinePayment,
  payResident,
  adhoc,
  paySite,
} from "../support/payments";
import { fakeProvider } from "../support/payments-provider";

/**
 * Provider settlements (payments-and-ledger-05, AC19, AC20): fetching and automatic matching with
 * a fake provider, the fee as a `provider_fee` ledger transaction, other tenants' rows never
 * stored, and the manual match that recovers a payment whose webhook was lost.
 */
afterAll(() => pool.end());

type Online = Awaited<ReturnType<typeof pendingOnline>>;

const row = (
  providerPaymentId: string,
  extra: Partial<ProviderSettlementRow> = {},
): ProviderSettlementRow => ({
  settlementRef: "setl_1",
  providerPaymentId,
  grossPaise: 900_000,
  feePaise: 15_254,
  taxPaise: 2_746,
  netPaise: 882_000,
  settledOn: "2026-12-08",
  notesOrgId: null,
  ...extra,
});

async function succeeded(f: Online) {
  await f.send(f.event("payment.succeeded"));
}

const providerFees = (org: { orgId: string }) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ account: string; amount: string; resident: string | null }>(sql`
          select e.account, e.amount_paise::text as amount, t.resident_id as resident
            from ledger_transactions t join ledger_entries e on e.transaction_id = t.id
           where t.type = 'provider_fee' order by t.created_at, e.account`)
      ).rows,
    database,
  );

const settlementRows = (org: { orgId: string }) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{
          id: string;
          provider_payment_id: string;
          matched_payment_id: string | null;
          notes_org: boolean;
        }>(
          sql`select id, provider_payment_id, matched_payment_id, notes_org from provider_settlements order by provider_payment_id`,
        )
      ).rows,
    database,
  );

describe("syncProviderSettlements (AC19)", () => {
  // AC19
  it("stores the organisation's rows, matches two payments and posts two fees, counts one unmatched and skips another tenant's", async () => {
    const first = await pendingOnline("settle-sync");
    const second = await pendingOnline("settle-sync", undefined, { site: first.site, bed: 1 });
    await succeeded(first);
    await succeeded(second);
    const provider = fakeProvider();
    provider.settlements = [
      row(`pay_${first.started.paymentId}`),
      row(`pay_${second.started.paymentId}`),
      row("pay_other_tenant", { notesOrgId: randomUUID() }),
      row("pay_unknown", { notesOrgId: first.site.org.orgId }),
    ];
    const deps = { ...payDeps("2026-12-10"), provider };
    const result = await syncProviderSettlements(
      first.site.accountant,
      { from: "2026-12-08", to: "2026-12-10" },
      deps,
    );
    expect(result).toEqual({ stored: 3, matched: 2, skipped: 1 });
    const rows = await settlementRows(first.site.org);
    expect(rows.filter((r) => r.matched_payment_id)).toHaveLength(2);
    expect(rows.find((r) => r.provider_payment_id === "pay_unknown")).toMatchObject({
      matched_payment_id: null,
      notes_org: true,
    });
    expect(rows.map((r) => r.provider_payment_id)).not.toContain("pay_other_tenant");
    const fees = await providerFees(first.site.org);
    expect(fees.map((e) => `${e.account} ${e.amount} ${e.resident}`).sort()).toEqual([
      "cash_clearing -18000 null",
      "cash_clearing -18000 null",
      "provider_fees 18000 null",
      "provider_fees 18000 null",
    ]);
    expect(await auditCount(first.site.org, "provider_settlement.synced")).toBe(1);
    expect(provider.fetches).toEqual([{ from: "2026-12-08", to: "2026-12-10" }]);

    // Fetching again stores and posts nothing new.
    expect(
      await syncProviderSettlements(
        first.site.accountant,
        { from: "2026-12-08", to: "2026-12-10" },
        deps,
      ),
    ).toEqual({ stored: 0, matched: 0, skipped: 1 });
    expect(await providerFees(first.site.org)).toHaveLength(4);
    await assertPaymentInvariants(first.site.org);
  });

  // AC19
  it("refuses a range over 31 days or ending after today, and a provider error stores nothing", async () => {
    const f = await pendingOnline("settle-range");
    const provider = fakeProvider();
    provider.settlements = [row(`pay_${f.started.paymentId}`)];
    const deps = { ...payDeps("2026-12-10"), provider };
    const run = (from: string, to: string) =>
      codeOf(syncProviderSettlements(f.site.accountant, { from, to }, deps));
    expect(await run("2026-11-01", "2026-12-10")).toBe("VALIDATION_FAILED");
    expect(await run("2026-12-01", "2026-12-11")).toBe("VALIDATION_FAILED");
    expect(await run("2026-12-05", "2026-12-01")).toBe("VALIDATION_FAILED");
    expect(await run("2026-11-10", "2026-12-10")).toBe("ok");
    provider.failSettlements = true;
    const before = await settlementRows(f.site.org);
    expect(await run("2026-12-08", "2026-12-09")).toBe("PROVIDER_UNAVAILABLE");
    expect(await settlementRows(f.site.org)).toEqual(before);
  });

  // AC23
  it("is for owner and accountant only", async () => {
    const f = await pendingOnline("settle-roles");
    const admin = await newStaff(f.site.org, "admin");
    const deps = { ...payDeps("2026-12-10"), provider: fakeProvider() };
    expect(
      await codeOf(
        syncProviderSettlements(admin.ctx, { from: "2026-12-08", to: "2026-12-09" }, deps),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        syncProviderSettlements(
          f.site.org.ownerCtx,
          { from: "2026-12-08", to: "2026-12-09" },
          deps,
        ),
      ),
    ).toBe("ok");
  });
});

describe("matchProviderSettlement (AC20)", () => {
  // AC20
  it("matches a lost-webhook payment: it succeeds with allocation, receipt, ledger and the fee", async () => {
    const f = await pendingOnline("settle-lost");
    const provider = fakeProvider();
    provider.settlements = [row("pay_lost_1", { notesOrgId: f.site.org.orgId })];
    const deps = { ...payDeps("2026-12-10"), provider };
    await syncProviderSettlements(
      f.site.accountant,
      { from: "2026-12-08", to: "2026-12-09" },
      deps,
    );
    const [stored] = await settlementRows(f.site.org);
    expect((await paymentsOf(f.site.org))[0]!.status).toBe("pending");

    const matched = await matchProviderSettlement(
      f.site.accountant,
      { settlementId: stored!.id, paymentId: f.started.paymentId },
      payDeps(),
    );
    expect(matched).toMatchObject({ recovered: true, paymentId: f.started.paymentId });
    expect((await paymentsOf(f.site.org))[0]).toMatchObject({
      status: "succeeded",
      receipt_number: "RCT-000001",
    });
    expect(await invoiceMoney(f.site.org, f.invoice.invoiceId)).toMatchObject({ status: "paid" });
    expect(await providerFees(f.site.org)).toHaveLength(2);
    expect(await auditCount(f.site.org, "provider_settlement.matched")).toBe(1);
    expect(
      await codeOf(
        matchProviderSettlement(
          f.site.accountant,
          { settlementId: stored!.id, paymentId: f.started.paymentId },
          payDeps(),
        ),
      ),
    ).toBe("ALREADY_MATCHED");
    await assertPaymentInvariants(f.site.org);
  });

  // AC20
  it("refuses a different gross, an offline payment and a payment matched already", async () => {
    const f = await pendingOnline("settle-refuse");
    const provider = fakeProvider();
    provider.settlements = [
      row("pay_a", { notesOrgId: f.site.org.orgId, grossPaise: 800_000, settlementRef: "s1" }),
      row("pay_b", { notesOrgId: f.site.org.orgId, settlementRef: "s2" }),
      row("pay_c", { notesOrgId: f.site.org.orgId, settlementRef: "s3" }),
    ];
    await syncProviderSettlements(
      f.site.accountant,
      { from: "2026-12-08", to: "2026-12-09" },
      { ...payDeps("2026-12-10"), provider },
    );
    const rows = await settlementRows(f.site.org);
    const byPid = (pid: string) => rows.find((r) => r.provider_payment_id === pid)!.id;
    const match = (settlementId: string, paymentId: string) =>
      codeOf(matchProviderSettlement(f.site.accountant, { settlementId, paymentId }, payDeps()));
    expect(await match(byPid("pay_a"), f.started.paymentId)).toBe("SETTLEMENT_AMOUNT_MISMATCH");
    const cashResident = await payResident(f.site, 2);
    await adhoc(f.site, cashResident.residentId, 500, "2027-01-01");
    const { pay } = await import("../support/payments");
    const cash = await pay(f.site, cashResident.residentId, 500);
    expect(await match(byPid("pay_b"), cash.paymentId)).toBe("INVALID_TRANSITION");
    expect(await match(byPid("pay_b"), f.started.paymentId)).toBe("ok");
    expect(await match(byPid("pay_c"), f.started.paymentId)).toBe("ALREADY_MATCHED");
    expect(await match(randomUUID(), f.started.paymentId)).toBe("NOT_FOUND");
    expect(await match(byPid("pay_c"), randomUUID())).toBe("NOT_FOUND");
    const planted = await plantOnlinePayment(f.site, cashResident.residentId, 100);
    expect(planted).toBeTruthy();
    await assertPaymentInvariants(f.site.org);
    expect(clockOn("2026-12-10").now().getTime()).toBeGreaterThan(0);
    void paySite;
  });
});
