import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { signSimulated, SIMULATED_SIGNATURE_HEADER } from "@/server/adapters/payments/simulated";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { startOnlinePayment, type PaymentsDeps } from "@/server/payments/online";
import { getOwnPayment } from "@/server/payments/portal";
import { appDatabaseUrl } from "../support/database";
import { newPortalResident } from "../support/allocation";
import { auditCount, clockOn, codeOf, LIMITS, placeStay } from "../support/billing";
import { database, pool } from "../support/inventory";
import {
  adhoc,
  assertPaymentInvariants,
  invoiceMoney,
  paymentsOf,
  paySite,
  payDeps,
} from "../support/payments";
import { FAKE_SECRET, fakeProvider } from "../support/payments-provider";

/**
 * Online payments (payments-and-ledger-03): AC12 starting one (the provider is called outside any
 * transaction), AC13 the simulated checkout end to end through the signed webhook handler, AC16
 * the expiry job with a fake clock.
 */
const holder = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/identity")>()),
  getPortalRouteCtx: async () => holder.ctx,
}));
vi.mock("next/server", () => ({ connection: async () => {} }));

const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

async function payer(label: string) {
  const site = await paySite(label, 4);
  const resident = await newPortalResident(site.org, "Payer");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2026-12-01",
  });
  const jan = await adhoc(site, resident.residentId, 5000, "2027-01-01");
  const feb = await adhoc(site, resident.residentId, 9000, "2027-02-01");
  return { site, resident, jan, feb };
}

const deps = (provider: ReturnType<typeof fakeProvider>, date = "2026-12-10"): PaymentsDeps => ({
  ...payDeps(date),
  limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 },
  provider,
  baseUrl: "http://localhost:3000",
});

const jobsOf = (org: { orgId: string }) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ id: string; run_after: Date; dedup_key: string; status: string }>(
          sql`select id, run_after, dedup_key, status from jobs where type = 'payments.expire_online' order by created_at`,
        )
      ).rows,
    database,
  );

describe("startOnlinePayment (AC12)", () => {
  // AC12
  it("writes one pending payment for both open invoices, enqueues the expiry job, audits and returns the URL, calling the provider outside any transaction", async () => {
    const p = await payer("online-start");
    const provider = fakeProvider();
    // The provider is called with no transaction open on the service's own connections.
    let busy = -1;
    provider.onCheckout = () => {
      busy = racePool.totalCount - racePool.idleCount;
    };
    const started = await startOnlinePayment(
      p.resident.ctx,
      { idempotencyKey: randomUUID() },
      { ...deps(provider), database: raceDatabase },
    );
    expect(busy).toBe(0);
    expect(started.checkoutUrl).toBe(`https://checkout.fake.example/pay/${started.paymentId}`);

    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({ status: "pending", method: "online", amount_paise: "1400000" });
    const requested = await withTenant(
      p.site.org,
      async (tx) =>
        (
          await tx.execute<{ ids: string[]; expires_at: Date; url: string; order_id: string }>(
            sql`select requested_invoice_ids as ids, expires_at, checkout_url as url, provider_order_id as order_id from payments where id = ${started.paymentId}`,
          )
        ).rows[0]!,
      database,
    );
    expect(requested.ids.sort()).toEqual([p.jan.invoiceId, p.feb.invoiceId].sort());
    expect(requested.url).toBe(started.checkoutUrl);
    expect(requested.order_id).toBe(`fake_order_${started.paymentId}`);
    const [job] = await jobsOf(p.site.org);
    expect(job!.dedup_key).toBe(`payment_expire:${started.paymentId}`);
    // 30 minutes of expiry plus 5 minutes of grace after the start (04:00Z on the fake clock).
    expect(new Date(job!.run_after).toISOString()).toBe("2026-12-10T04:35:00.000Z");
    expect(new Date(requested.expires_at).toISOString()).toBe("2026-12-10T04:30:00.000Z");
    expect(await auditCount(p.site.org, "payment.started")).toBe(1);
    expect(provider.checkouts[0]).toMatchObject({
      amountPaise: 1_400_000,
      orgId: p.site.org.orgId,
    });
    await assertPaymentInvariants(p.site.org);
  });

  // AC12
  it("rejects an amount below ₹1 or above what is due, and nothing due, and refuses staff", async () => {
    const p = await payer("online-validate");
    const provider = fakeProvider();
    const start = (extra: Record<string, unknown>) =>
      codeOf(
        startOnlinePayment(
          p.resident.ctx,
          { idempotencyKey: randomUUID(), ...extra },
          deps(provider),
        ),
      );
    expect(await start({ amountPaise: 99 })).toBe("VALIDATION_FAILED");
    expect(await start({ amountPaise: 1_400_001 })).toBe("VALIDATION_FAILED");
    expect(await start({ invoiceIds: [p.jan.invoiceId], amountPaise: 500_001 })).toBe(
      "VALIDATION_FAILED",
    );
    expect(provider.checkouts).toHaveLength(0);
    expect(
      await codeOf(
        startOnlinePayment(p.site.accountant, { idempotencyKey: randomUUID() }, deps(provider)),
      ),
    ).toBe("FORBIDDEN");
    const none = await newPortalResident(p.site.org, "Nothing");
    await placeStay(p.site.org, {
      propertyId: p.site.propertyId,
      bedId: p.site.bedIds[1]!,
      residentId: none.residentId,
      from: "2026-12-01",
    });
    expect(
      await codeOf(startOnlinePayment(none.ctx, { idempotencyKey: randomUUID() }, deps(provider))),
    ).toBe("NOTHING_DUE");
  });

  // AC12
  it("fails the payment with PROVIDER_UNAVAILABLE when the provider errors", async () => {
    const p = await payer("online-down");
    const provider = fakeProvider();
    provider.failCheckout = true;
    expect(
      await codeOf(
        startOnlinePayment(p.resident.ctx, { idempotencyKey: randomUUID() }, deps(provider)),
      ),
    ).toBe("PROVIDER_UNAVAILABLE");
    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({ status: "failed", failure_code: "PROVIDER_UNAVAILABLE" });
    expect(await auditCount(p.site.org, "payment.failed")).toBe(1);
  });

  // AC12
  it("returns the same payment for the same key and supersedes the old one for a new key", async () => {
    const p = await payer("online-again");
    const provider = fakeProvider();
    const key = randomUUID();
    const first = await startOnlinePayment(p.resident.ctx, { idempotencyKey: key }, deps(provider));
    const again = await startOnlinePayment(p.resident.ctx, { idempotencyKey: key }, deps(provider));
    expect(again).toMatchObject({ paymentId: first.paymentId, existing: true });
    expect(provider.checkouts).toHaveLength(1);
    const second = await startOnlinePayment(
      p.resident.ctx,
      { idempotencyKey: randomUUID() },
      deps(provider),
    );
    expect(second.paymentId).not.toBe(first.paymentId);
    const rows = await paymentsOf(p.site.org, p.resident.residentId);
    expect(rows.map((r) => [r.id, r.status, r.failure_code])).toEqual([
      [first.paymentId, "failed", "SUPERSEDED"],
      [second.paymentId, "pending", null],
    ]);
  });
});

/** Loads the routes in a fresh module graph under a known environment. */
async function routes() {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", appDatabaseUrl());
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("PAYMENT_PROVIDER", "simulated");
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", FAKE_SECRET);
  const checkout = await import("@/app/api/simulated-provider/checkout/[orderId]/route");
  const online = await import("@/server/payments/online");
  return { checkout, online };
}

const press = (
  checkout: Awaited<ReturnType<typeof routes>>["checkout"],
  orderId: string,
  outcome: string,
) =>
  checkout.POST(
    new Request(`http://localhost/api/simulated-provider/checkout/${orderId}`, {
      method: "POST",
      body: new URLSearchParams({ outcome }),
    }),
    { params: Promise.resolve({ orderId }) } as never,
  );

describe("the simulated checkout (AC13)", () => {
  // AC13
  it("Pay: a signed event succeeds the payment, requested invoices first, receipt, ledger, system audit and notice; the 303 lands on the return page", async () => {
    const p = await payer("online-pay");
    const { checkout, online } = await routes();
    holder.ctx = p.resident.ctx;
    const started = await online.startOnlinePayment(
      p.resident.ctx,
      { invoiceIds: [p.feb.invoiceId], amountPaise: 700_000, idempotencyKey: randomUUID() },
      { ...payDeps(), baseUrl: "http://localhost:3000" },
    );
    expect(started.checkoutUrl).toBe(`/simulated-checkout/${started.paymentId}`);

    // Opening the checkout or the return page (any query string) changes nothing.
    const before = await paymentsOf(p.site.org, p.resident.residentId);
    expect(before[0]!.status).toBe("pending");
    expect((await getOwnPayment(p.resident.ctx, { paymentId: started.paymentId })).status).toBe(
      "pending",
    );
    expect(await paymentsOf(p.site.org, p.resident.residentId)).toEqual(before);

    const response = await press(checkout, `sim_order_${started.paymentId}`, "pay");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`/portal/payments/${started.paymentId}`);

    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({ status: "succeeded", receipt_number: "RCT-000001" });
    // The February invoice was requested: it takes the 7,000 before the older January one.
    expect(await invoiceMoney(p.site.org, p.feb.invoiceId)).toMatchObject({
      status: "partially_paid",
      allocated: 700_000,
    });
    expect(await invoiceMoney(p.site.org, p.jan.invoiceId)).toMatchObject({ status: "issued" });
    const audit = await withTenant(
      p.site.org,
      async (tx) =>
        (
          await tx.execute<{ actor_user_id: string | null; actor_role: string | null }>(
            sql`select actor_user_id, actor_role from audit_log where action = 'payment.succeeded'`,
          )
        ).rows,
      database,
    );
    expect(audit).toEqual([{ actor_user_id: null, actor_role: null }]);
    const notices = await withTenant(
      p.site.org,
      async (tx) =>
        (
          await tx.execute<{ title: string }>(
            sql`select title from notifications where user_id = ${p.resident.userId}`,
          )
        ).rows,
      database,
    );
    expect(notices).toEqual([{ title: "Payment received: RCT-000001" }]);
    expect((await getOwnPayment(p.resident.ctx, { paymentId: started.paymentId })).status).toBe(
      "succeeded",
    );
    await assertPaymentInvariants(p.site.org);
    vi.unstubAllEnvs();
  });

  // AC13
  it("Fail leaves the payment failed with a payment.failed row", async () => {
    const p = await payer("online-fail");
    const { checkout, online } = await routes();
    holder.ctx = p.resident.ctx;
    const started = await online.startOnlinePayment(
      p.resident.ctx,
      { idempotencyKey: randomUUID() },
      { ...payDeps(), baseUrl: "http://localhost:3000" },
    );
    const response = await press(checkout, `sim_order_${started.paymentId}`, "fail");
    expect(response.status).toBe(303);
    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({
      status: "failed",
      failure_code: "DECLINED",
      receipt_number: null,
    });
    expect(await auditCount(p.site.org, "payment.failed")).toBe(1);
    // The checkout of a payment that is no longer pending refuses.
    expect((await press(checkout, `sim_order_${started.paymentId}`, "pay")).status).toBe(409);
    // Another resident can't use it, and neither can the wrong provider mode.
    const other = await newPortalResident(p.site.org, "Other");
    holder.ctx = other.ctx;
    expect((await press(checkout, `sim_order_${started.paymentId}`, "pay")).status).toBe(404);
    vi.unstubAllEnvs();
  });

  // AC13
  it("answers 404 when PAYMENT_PROVIDER isn't simulated", async () => {
    const p = await payer("online-mode");
    const { checkout } = await routes();
    vi.stubEnv("PAYMENT_PROVIDER", "razorpay");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "x");
    vi.resetModules();
    const fresh = await import("@/app/api/simulated-provider/checkout/[orderId]/route");
    holder.ctx = p.resident.ctx;
    expect((await press(fresh, `sim_order_${randomUUID()}`, "pay")).status).toBe(404);
    expect(checkout).toBeDefined();
    vi.unstubAllEnvs();
  });

  // AC28
  it("shows 'Pay' on open invoices only (source scan of the portal pages)", () => {
    const list = readFileSync("src/app/portal/invoices/page.tsx", "utf8");
    expect(list).toMatch(/amountDuePaise > 0/);
    expect(list).toMatch(/\/portal\/payments\?invoice=/);
    const detail = readFileSync("src/app/portal/invoices/[invoiceId]/page.tsx", "utf8");
    expect(detail).toMatch(/amountDuePaise > 0/);
  });
});

describe("the expiry job (AC16)", () => {
  async function pending(label: string) {
    const p = await payer(label);
    const provider = fakeProvider();
    const started = await startOnlinePayment(
      p.resident.ctx,
      { idempotencyKey: randomUUID() },
      deps(provider),
    );
    const [job] = await jobsOf(p.site.org);
    return { p, started, jobId: job!.id };
  }
  const work = (p: Awaited<ReturnType<typeof payer>>, jobId: string, at: string) => {
    const clock = clockOn("2026-12-10");
    clock.set(at);
    return runJobs({
      budgetMs: 10_000,
      only: [jobId],
      orgId: p.site.org.orgId,
      clock,
      database,
      limits: LIMITS,
      services: { limits: LIMITS },
    });
  };

  // AC16
  it("leaves a payment pending a millisecond early and fails it (EXPIRED, system audit) at expires_at plus 5 minutes", async () => {
    const { p, jobId, started } = await pending("online-expire");
    await work(p, jobId, "2026-12-10T04:34:59.999Z");
    expect((await paymentsOf(p.site.org, p.resident.residentId))[0]!.status).toBe("pending");
    await work(p, jobId, "2026-12-10T04:35:00.000Z");
    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({
      id: started.paymentId,
      status: "failed",
      failure_code: "EXPIRED",
    });
    expect(await auditCount(p.site.org, "payment.failed")).toBe(1);
  });

  // AC16
  it("changes nothing for a succeeded payment", async () => {
    const { p, jobId, started } = await pending("online-expire-ok");
    const raw = new TextEncoder().encode(
      JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: "payment.succeeded",
        orgId: p.site.org.orgId,
        paymentId: started.paymentId,
        orderId: `fake_order_${started.paymentId}`,
        providerPaymentId: "pay_x",
        amountPaise: 1_400_000,
      }),
    );
    const { handleWebhook } = await import("@/server/payments/online");
    const provider = fakeProvider();
    const result = await handleWebhook(
      raw,
      new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(FAKE_SECRET, raw) }),
      { provider, database, log: { info: () => undefined, warn: () => undefined } },
    );
    expect(result.status).toBe("applied");
    await work(p, jobId, "2026-12-10T05:00:00.000Z");
    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment!.status).toBe("succeeded");
    expect(await auditCount(p.site.org, "payment.failed")).toBe(0);
    await assertPaymentInvariants(p.site.org);
  });
});
