import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { startOnlinePayment } from "@/server/payments/online";
import { recordOfflinePayment } from "@/server/payments/record";
import { matchProviderSettlement, syncProviderSettlements } from "@/server/payments/settlements";
import { appDatabaseUrl } from "../support/database";
import { addProperty, auditCount, codeOf, LIMITS } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import { adhoc, payDeps, paymentsOf, payResident, pendingOnline } from "../support/payments";
import { fakeProvider } from "../support/payments-provider";

/**
 * Spec-review fixes for payments: one provider payment never yields two receipts, a superseded
 * payment is audited, settlement matching respects the property scope, the webhook body is read
 * with a byte cap, and an idempotent retry is scope-checked and method-checked.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));
afterAll(() => pool.end());

const settle = (providerPaymentId: string, orgId: string, ref = "s1") => ({
  settlementRef: ref,
  providerPaymentId,
  grossPaise: 900_000,
  feePaise: 1_000,
  taxPaise: 180,
  netPaise: 898_820,
  settledOn: "2026-12-08",
  notesOrgId: orgId,
});

const settlements = (org: { orgId: string }) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ id: string; provider_payment_id: string; matched: string | null }>(
          sql`select id, provider_payment_id, matched_payment_id as matched from provider_settlements order by settlement_ref`,
        )
      ).rows,
    database,
  );

describe("one provider payment never yields two receipts", () => {
  it("refuses a manual match whose provider payment id belongs to another payment or differs from the payment's own", async () => {
    const a = await pendingOnline("fix-id");
    const b = await pendingOnline("fix-id", undefined, { site: a.site, bed: 1 });
    await b.send(b.event("payment.succeeded"));
    const provider = fakeProvider();
    provider.settlements = [
      settle(`pay_${b.started.paymentId}`, a.site.org.orgId, "s1"),
      settle(`pay_${b.started.paymentId}`, a.site.org.orgId, "s2"),
      settle("pay_other", a.site.org.orgId, "s3"),
    ];
    await syncProviderSettlements(
      a.site.accountant,
      { from: "2026-12-08", to: "2026-12-10" },
      { ...payDeps("2026-12-10"), provider },
    );
    const rows = await settlements(a.site.org);
    const byRef = rows.find(
      (r) =>
        r.matched === null &&
        r.provider_payment_id.startsWith("pay_") &&
        r.provider_payment_id !== "pay_other",
    )!;
    const audits = await auditCount(a.site.org, "provider_settlement.matched");
    // The id is already on payment B: A can't take it.
    expect(
      await codeOf(
        matchProviderSettlement(
          a.site.accountant,
          { settlementId: byRef.id, paymentId: a.started.paymentId },
          payDeps(),
        ),
      ),
    ).toBe("CONFLICT");
    expect((await paymentsOf(a.site.org, a.resident.residentId))[0]!.status).toBe("pending");
    expect(await auditCount(a.site.org, "provider_settlement.matched")).toBe(audits);
    // B already carries its own id: a settlement with another id can't be matched to it.
    const other = rows.find((r) => r.provider_payment_id === "pay_other")!;
    expect(
      await codeOf(
        matchProviderSettlement(
          a.site.accountant,
          { settlementId: other.id, paymentId: b.started.paymentId },
          payDeps(),
        ),
      ),
    ).toBe("ALREADY_MATCHED");
  });

  it("flags a webhook whose provider payment id is on another payment, and a differing one on a succeeded payment is not matched", async () => {
    const a = await pendingOnline("fix-hook");
    const b = await pendingOnline("fix-hook", undefined, { site: a.site, bed: 1 });
    await b.send(b.event("payment.succeeded"));
    const result = await a.send(
      a.event("payment.succeeded", { providerPaymentId: `pay_${b.started.paymentId}` }),
    );
    expect(result.status).toBe("no_change");
    expect((await paymentsOf(a.site.org, a.resident.residentId))[0]!.status).toBe("pending");
    const events = await withTenant(
      a.site.org,
      async (tx) =>
        (
          await tx.execute<{ error_code: string | null }>(
            sql`select error_code from payment_events where outcome = 'error'`,
          )
        ).rows,
      database,
    );
    expect(events).toEqual([{ error_code: "PROVIDER_PAYMENT_CONFLICT" }]);
  });
});

describe("audit and scope", () => {
  it("audits the payment a new start supersedes", async () => {
    const f = await pendingOnline("fix-supersede");
    const before = await auditCount(f.site.org, "payment.failed");
    await startOnlinePayment(
      f.resident.ctx,
      { idempotencyKey: randomUUID() },
      {
        ...payDeps(),
        limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 },
        provider: fakeProvider(),
        baseUrl: "http://x",
      },
    );
    expect(await auditCount(f.site.org, "payment.failed")).toBe(before + 1);
  });

  it("sync only auto-matches payments in the caller's property scope", async () => {
    const f = await pendingOnline("fix-scope");
    await f.send(f.event("payment.succeeded"));
    const other = await addProperty(f.site, "SCP2");
    const scoped = await newStaff(f.site.org, "accountant", [other.propertyId]);
    const provider = fakeProvider();
    provider.settlements = [settle(`pay_${f.started.paymentId}`, f.site.org.orgId)];
    const result = await syncProviderSettlements(
      scoped.ctx,
      { from: "2026-12-08", to: "2026-12-10" },
      { ...payDeps("2026-12-10"), provider },
    );
    expect(result).toEqual({ stored: 1, matched: 0, skipped: 0 });
    const fees = await withTenant(
      f.site.org,
      async (tx) =>
        (
          await tx.execute<{ n: string }>(
            sql`select count(*)::text n from ledger_transactions where type = 'provider_fee'`,
          )
        ).rows[0]!.n,
      database,
    );
    expect(fees).toBe("0");
  });
});

describe("the webhook body cap", () => {
  it("refuses an oversized body without content-length and stops reading", async () => {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", appDatabaseUrl());
    vi.stubEnv("APP_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER", "simulated");
    const route = await import("@/app/api/webhooks/payments/[provider]/route");
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(97));
        if (pulled >= 500) controller.close();
      },
    });
    const request = new Request("http://localhost/api/webhooks/payments/simulated", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    const response = await route.POST(request, {
      params: Promise.resolve({ provider: "simulated" }),
    } as never);
    expect(response.status).toBe(400);
    expect(pulled).toBeLessThan(200);
    vi.unstubAllEnvs();
  });
});

describe("an idempotent retry of a recorded payment", () => {
  it("is scope-checked, and a different method is a conflict", async () => {
    const f = await pendingOnline("fix-retry");
    const r = await payResident(f.site, 2);
    await adhoc(f.site, r.residentId, 500, "2027-01-01");
    const key = randomUUID();
    const body = {
      residentId: r.residentId,
      propertyId: f.site.propertyId,
      amountPaise: 10_000,
      method: "cash" as const,
      receivedOn: "2026-12-10",
      idempotencyKey: key,
    };
    const first = await recordOfflinePayment(f.site.accountant, body, payDeps());
    expect(await recordOfflinePayment(f.site.accountant, body, payDeps())).toMatchObject({
      paymentId: first.paymentId,
      existing: true,
    });
    expect(
      await codeOf(
        recordOfflinePayment(
          f.site.accountant,
          { ...body, method: "bank_transfer", reference: "UTR1" },
          payDeps(),
        ),
      ),
    ).toBe("CONFLICT");
    const other = await addProperty(f.site, "RTY2");
    const outside = await newStaff(f.site.org, "accountant", [other.propertyId]);
    expect(await codeOf(recordOfflinePayment(outside.ctx, body, payDeps()))).toBe("NOT_FOUND");
  });
});
