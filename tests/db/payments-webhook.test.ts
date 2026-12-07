import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { signSimulated, SIMULATED_SIGNATURE_HEADER } from "@/server/adapters/payments/simulated";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { handleWebhook, startOnlinePayment } from "@/server/payments/online";
import { appDatabaseUrl } from "../support/database";
import { newPortalResident } from "../support/allocation";
import { auditCount, placeStay } from "../support/billing";
import { database, pool } from "../support/inventory";
import {
  adhoc,
  assertPaymentInvariants,
  invoiceMoney,
  paymentCounts,
  paymentsOf,
  payDeps,
  paySite,
} from "../support/payments";
import { FAKE_SECRET, fakeProvider } from "../support/payments-provider";

/**
 * The signed webhook (payments-and-ledger-03, AC14, AC15): duplicates create one payment, every
 * refusal leaves nothing behind, the state machine's rows (mismatch, late capture, reversal),
 * and no raw payload in a stored event.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));

const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

async function pendingPayment(label: string) {
  const site = await paySite(label, 3);
  const resident = await newPortalResident(site.org, "Webhook");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2026-12-01",
  });
  const invoice = await adhoc(site, resident.residentId, 9000, "2027-01-01");
  const provider = fakeProvider();
  const started = await startOnlinePayment(
    resident.ctx,
    { idempotencyKey: randomUUID() },
    {
      ...payDeps(),
      limits: { ...payDeps().limits, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 },
      provider,
      baseUrl: "http://localhost:3000",
    },
  );
  const event = (type: string, extra: Record<string, unknown> = {}, id = `evt_${randomUUID()}`) =>
    bytes({
      id,
      type,
      orgId: site.org.orgId,
      paymentId: started.paymentId,
      orderId: `fake_order_${started.paymentId}`,
      providerPaymentId: `pay_${started.paymentId}`,
      amountPaise: 900_000,
      ...extra,
    });
  const signed = (raw: Uint8Array, secret = FAKE_SECRET) =>
    new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(secret, raw) });
  const send = (raw: Uint8Array, headers = signed(raw), database = raceDatabase) =>
    handleWebhook(raw, headers, {
      provider,
      database,
      clock: payDeps().clock,
      log: { info: () => undefined, warn: () => undefined },
    });
  return { site, resident, invoice, started, event, signed, send, provider };
}

const events = (org: { orgId: string }) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<Record<string, unknown>>(
          sql`select * from payment_events order by received_at, id`,
        )
      ).rows,
    database,
  );

describe("duplicate callbacks (AC14)", () => {
  // AC14
  it("the same signed event twice, and five at once, leave one event, one succeeded payment, one receipt, one ledger transaction and one audit row", async () => {
    const p = await pendingPayment("hook-dup");
    const raw = p.event("payment.succeeded", {}, "evt_same");
    const first = await p.send(raw);
    expect(first).toEqual({ httpStatus: 200, status: "applied" });
    expect(await p.send(raw)).toEqual({ httpStatus: 200, status: "duplicate" });
    const burst = await Promise.all(Array.from({ length: 5 }, () => p.send(raw)));
    expect(burst.every((r) => r.status === "duplicate")).toBe(true);
    expect(await events(p.site.org)).toHaveLength(1);
    const [payment] = await paymentsOf(p.site.org, p.resident.residentId);
    expect(payment).toMatchObject({ status: "succeeded", receipt_number: "RCT-000001" });
    expect((await paymentCounts(p.site.org)).ledger_transactions).toBe("2");
    expect(await auditCount(p.site.org, "payment.succeeded")).toBe(1);
    expect(await invoiceMoney(p.site.org, p.invoice.invoiceId)).toMatchObject({ status: "paid" });
    await assertPaymentInvariants(p.site.org);
  });

  // AC14
  it("five concurrent posts of one fresh event apply it once", async () => {
    const p = await pendingPayment("hook-race");
    const raw = p.event("payment.succeeded", {}, "evt_race");
    const results = await Promise.all(Array.from({ length: 5 }, () => p.send(raw)));
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(results.filter((r) => r.status === "duplicate")).toHaveLength(4);
    expect(await events(p.site.org)).toHaveLength(1);
    expect(await auditCount(p.site.org, "payment.succeeded")).toBe(1);
    await assertPaymentInvariants(p.site.org);
  });

  // AC14
  it("two different events that both confirm one payment give no_change the second time", async () => {
    const p = await pendingPayment("hook-two");
    expect((await p.send(p.event("payment.succeeded"))).status).toBe("applied");
    expect((await p.send(p.event("payment.succeeded"))).status).toBe("no_change");
    expect((await paymentCounts(p.site.org)).ledger_transactions).toBe("2");
    expect(await auditCount(p.site.org, "payment.succeeded")).toBe(1);
    expect(await events(p.site.org)).toHaveLength(2);
    // A failure after a success is no change either.
    expect((await p.send(p.event("payment.failed", { amountPaise: null }))).status).toBe(
      "no_change",
    );
    await assertPaymentInvariants(p.site.org);
  });
});

describe("refusals and the state machine (AC15)", () => {
  // AC15
  it("refuses a bad or missing signature (401) and a malformed or oversized body (400), storing nothing", async () => {
    const p = await pendingPayment("hook-refuse");
    const raw = p.event("payment.succeeded");
    const before = await paymentCounts(p.site.org);
    expect(
      (await p.send(raw, p.signed(raw, "wrong-secret-0123456789abcdef-0123456789"))).httpStatus,
    ).toBe(401);
    expect((await p.send(raw, new Headers())).httpStatus).toBe(401);
    const tampered = new Uint8Array(raw);
    tampered[10] = tampered[10]! ^ 1;
    expect((await p.send(tampered, p.signed(raw))).httpStatus).toBe(401);
    const malformed = bytes({ hello: "world" });
    expect((await p.send(malformed)).httpStatus).toBe(400);
    const notJson = new TextEncoder().encode("{{{");
    expect((await p.send(notJson)).httpStatus).toBe(400);
    const huge = new Uint8Array(70 * 1024).fill(97);
    expect((await p.send(huge)).httpStatus).toBe(400);
    expect(await events(p.site.org)).toEqual([]);
    expect(await paymentCounts(p.site.org)).toEqual(before);
    expect((await paymentsOf(p.site.org))[0]!.status).toBe("pending");
  });

  // AC15
  it("ignores an unknown organisation and another organisation's payment id, storing nothing in either", async () => {
    const a = await pendingPayment("hook-iso-a");
    const b = await pendingPayment("hook-iso-b");
    const unknown = bytes({
      id: "evt_u",
      type: "payment.succeeded",
      orgId: randomUUID(),
      paymentId: a.started.paymentId,
      orderId: "x",
      providerPaymentId: "pay_x",
      amountPaise: 900_000,
    });
    expect(await a.send(unknown)).toEqual({ httpStatus: 200, status: "ignored" });
    // A's signed event for A's organisation, naming B's payment.
    const crossed = bytes({
      id: "evt_c",
      type: "payment.succeeded",
      orgId: a.site.org.orgId,
      paymentId: b.started.paymentId,
      orderId: "x",
      providerPaymentId: "pay_x",
      amountPaise: 900_000,
    });
    expect(await a.send(crossed)).toEqual({ httpStatus: 200, status: "ignored" });
    expect(await events(a.site.org)).toEqual([]);
    expect(await events(b.site.org)).toEqual([]);
    expect((await paymentsOf(b.site.org))[0]!.status).toBe("pending");
  });

  // AC15
  it("keeps a payment pending when the amount differs, flagged on the event", async () => {
    const p = await pendingPayment("hook-mismatch");
    const result = await p.send(p.event("payment.succeeded", { amountPaise: 800_000 }));
    expect(result.status).toBe("no_change");
    expect((await paymentsOf(p.site.org))[0]!.status).toBe("pending");
    const [row] = await events(p.site.org);
    expect(row).toMatchObject({ outcome: "error", error_code: "AMOUNT_MISMATCH" });
    await assertPaymentInvariants(p.site.org);
  });

  // AC15
  it("records a late capture after a failure (expired or superseded)", async () => {
    const p = await pendingPayment("hook-late");
    await p.send(
      p.event("payment.failed", {
        providerPaymentId: null,
        amountPaise: null,
        reasonCode: "DECLINED",
      }),
    );
    expect((await paymentsOf(p.site.org))[0]!.status).toBe("failed");
    expect((await p.send(p.event("payment.succeeded"))).status).toBe("applied");
    const [payment] = await paymentsOf(p.site.org);
    expect(payment).toMatchObject({ status: "succeeded", receipt_number: "RCT-000001" });
    await assertPaymentInvariants(p.site.org);
  });

  // AC15
  it("reverses a succeeded online payment on a verified reversal event, as in AC9", async () => {
    const p = await pendingPayment("hook-reverse");
    await p.send(p.event("payment.succeeded"));
    expect((await p.send(p.event("payment.reversed"))).status).toBe("applied");
    const [payment] = await paymentsOf(p.site.org);
    expect(payment).toMatchObject({
      status: "reversed",
      reverse_reason: "Reversed by the payment provider",
    });
    expect(await invoiceMoney(p.site.org, p.invoice.invoiceId)).toMatchObject({
      status: "issued",
      allocated: 0,
    });
    expect(await auditCount(p.site.org, "payment.reversed")).toBe(1);
    expect((await p.send(p.event("payment.reversed"))).status).toBe("no_change");
    await assertPaymentInvariants(p.site.org);
  });

  // AC15
  it("stores no raw payload: only parsed fields and a body hash", async () => {
    const p = await pendingPayment("hook-noraw");
    const raw = p.event("payment.succeeded", {}, "evt_raw");
    await p.send(raw);
    const [row] = await events(p.site.org);
    expect(Object.keys(row!).sort()).toEqual(
      [
        "amount_paise",
        "body_sha256",
        "error_code",
        "event_id",
        "id",
        "kind",
        "org_id",
        "outcome",
        "payment_id",
        "provider",
        "provider_payment_id",
        "received_at",
      ].sort(),
    );
    const text = JSON.stringify(row);
    expect(text).not.toContain("orderId");
    expect(text).not.toContain("fake_order_");
    expect(row!.body_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  // AC24
  it("still applies a verified webhook for an organisation that turned read-only", async () => {
    const p = await pendingPayment("hook-ro");
    await withTenant(
      p.site.org,
      (tx) => tx.execute(sql`update subscriptions set status = 'read_only'`),
      database,
    ).catch(() => undefined);
    expect((await p.send(p.event("payment.succeeded"))).status).toBe("applied");
    await assertPaymentInvariants(p.site.org);
  });
});

describe("the route (AC15)", () => {
  async function route(provider = "simulated") {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", appDatabaseUrl());
    vi.stubEnv("APP_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER", provider);
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", FAKE_SECRET);
    if (provider === "razorpay") {
      vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
      vi.stubEnv("RAZORPAY_KEY_SECRET", "x");
    }
    return import("@/app/api/webhooks/payments/[provider]/route");
  }
  const post = (
    handlers: Awaited<ReturnType<typeof route>>,
    provider: string,
    body: Uint8Array,
    headers: Record<string, string> = {},
  ) =>
    handlers.POST(
      new Request(`http://localhost/api/webhooks/payments/${provider}`, {
        method: "POST",
        body: body as unknown as BodyInit,
        headers,
      }),
      { params: Promise.resolve({ provider }) } as never,
    );

  // AC15
  it("answers 401 without a signature, 404 for an unknown or unselected provider and 405 for GET; 200 applied for a signed event", async () => {
    const p = await pendingPayment("hook-route");
    const handlers = await route();
    const raw = p.event("payment.succeeded");
    expect((await post(handlers, "simulated", raw)).status).toBe(401);
    expect((await post(handlers, "razorpay", raw)).status).toBe(404);
    expect((await post(handlers, "nonsense", raw)).status).toBe(404);
    const get = await handlers.GET(new Request("http://localhost/x"), {} as never);
    expect(get.status).toBe(405);
    const response = await post(handlers, "simulated", raw, {
      [SIMULATED_SIGNATURE_HEADER]: signSimulated(FAKE_SECRET, raw),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "applied" });
    const huge = new Uint8Array(70 * 1024).fill(97);
    expect(
      (await post(handlers, "simulated", huge, { "content-length": String(huge.length) })).status,
    ).toBe(400);
    vi.unstubAllEnvs();
  });
});
