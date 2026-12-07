import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { createSimulatedProvider } from "@/server/adapters/payments/simulated";
import { signSimulated, SIMULATED_SIGNATURE_HEADER } from "@/server/adapters/payments/simulated";
import { seedDemoStays } from "@/server/allocation/demo";
import { seedDemoBilling } from "@/server/billing/demo";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { resolvePortalCtx } from "@/server/identity/ctx";
import { seedDemo, type DemoSite } from "@/server/identity/demo";
import { seedDemoPayments } from "@/server/payments/demo";
import { handleWebhook, startOnlinePayment } from "@/server/payments/online";
import { getOwnPayments } from "@/server/payments/portal";
import { receiptPdfUrl } from "@/server/payments/receipt-url";
import { seedDemoResidents } from "@/server/residents/demo";
import { appDatabaseUrl } from "../support/database";
import { LIMITS } from "../support/billing";
import { assertPaymentInvariants } from "../support/payments";

/**
 * The demo payments (payments-and-ledger-06, AC27; ADR-017), against the real database as app_rw:
 * on DEMO-1 a cash payment, a partial UPI payment, an advance used by a later invoice, a succeeded
 * simulated online payment with a matched settlement and fee, one reversal, one pending claim from
 * the demo resident with a proof, and one unmatched settlement; the demo resident pays a remaining
 * invoice through the simulated provider and downloads the receipt; seeding twice changes nothing.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const database = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const run = randomUUID().slice(0, 8);
const proofStorage = createLocalStorage({
  dir: join(tmpdir(), `hostel-demo-proofs-${run}`),
  secret: "test-only-secret-0123456789abcdef-demo-proofs",
});

async function seed(label: string) {
  const site: DemoSite = {
    name: `Demo Payments ${label} ${run}`,
    slug: `demo-pay-${label}-${run}`,
    emailDomain: `${label}-${run}.demo-pay.example`,
  };
  const clock = fakeClock("2027-01-20T06:00:00Z");
  const demo = await seedDemo(database, site);
  const resident = demo.accounts.find((a) => a.role === "resident")!;
  await seedDemoResidents(database, {
    orgId: demo.orgId,
    residentUserId: resident.userId,
    residentEmail: resident.email,
    emailDomain: site.emailDomain,
  });
  await seedDemoStays(database, { orgId: demo.orgId }, clock);
  await seedDemoBilling(database, { orgId: demo.orgId }, clock, LIMITS);
  const payments = await seedDemoPayments(
    database,
    { orgId: demo.orgId, residentUserId: resident.userId },
    clock,
    { storage: proofStorage },
  );
  return { demo, resident, payments, clock };
}

const rows = <T extends Record<string, unknown>>(orgId: string, query: ReturnType<typeof sql>) =>
  withTenant({ orgId }, async (tx) => (await tx.execute<T>(query)).rows, database);

describe("the demo payments (AC27)", () => {
  // AC27
  it("seeds the payments the spec lists, and seeding twice changes nothing", async () => {
    const { demo, resident, payments, clock } = await seed("main");
    const orgId = demo.orgId;
    expect(payments.paymentsCreated).toBeGreaterThanOrEqual(6);
    const byKind = await rows<{
      method: string;
      status: string;
      proof_status: string | null;
      n: string;
    }>(
      orgId,
      sql`select method, status, proof_status, count(*)::text as n from payments group by 1, 2, 3 order by 1, 2, 3`,
    );
    const has = (method: string, status: string, proof: string | null = null) =>
      byKind.some((r) => r.method === method && r.status === status && r.proof_status === proof);
    expect(has("cash", "succeeded")).toBe(true);
    expect(has("upi_offline", "succeeded")).toBe(true);
    expect(has("bank_transfer", "succeeded")).toBe(true);
    expect(has("cash", "reversed")).toBe(true);
    expect(has("online", "succeeded")).toBe(true);
    expect(has("upi_offline", "pending", "pending")).toBe(true);

    const settlements = await rows<{ matched: boolean; n: string }>(
      orgId,
      sql`select (matched_payment_id is not null) as matched, count(*)::text as n from provider_settlements group by 1 order by 1`,
    );
    expect(settlements).toEqual([
      { matched: false, n: "1" },
      { matched: true, n: "1" },
    ]);
    const fees = await rows<{ n: string }>(
      orgId,
      sql`select count(*)::text as n from ledger_transactions where type = 'provider_fee'`,
    );
    expect(fees[0]!.n).toBe("1");
    // The advance was used by the later invoice.
    const advance = await rows<{ status: string }>(
      orgId,
      sql`select i.status from invoices i join invoice_lines l on l.invoice_id = i.id
           where l.description like 'Laundry (paid from advance)%'`,
    );
    expect(advance.map((r) => r.status)).toEqual(["paid"]);
    await assertPaymentInvariants({ orgId });

    const before = await rows(orgId, sql`select count(*) from payments`);
    const again = await seedDemoPayments(
      database,
      { orgId, residentUserId: resident.userId },
      clock,
    );
    expect(again.paymentsCreated).toBe(0);
    expect(await rows(orgId, sql`select count(*) from payments`)).toEqual(before);
    await assertPaymentInvariants({ orgId });
  });

  // AC27
  it("the demo resident pays a remaining invoice through the simulated provider and downloads the receipt", async () => {
    const { demo, resident, clock } = await seed("pay");
    const orgId = demo.orgId;
    const resolved = await resolvePortalCtx(database, {
      sessionId: "s-demo",
      userId: resident.userId,
      name: "Demo",
      email: resident.email,
      emailVerified: true,
      twoFactorEnabled: false,
      activeMembershipId: null,
    });
    if (resolved.status !== "ok") throw new Error("no portal ctx for the demo resident");
    const ctx = resolved.ctx;
    const overview = await getOwnPayments(ctx, { database, limits: LIMITS });
    expect(
      overview.payments.some((p) => p.status === "pending" && p.proofStatus === "pending"),
    ).toBe(true);
    expect(overview.payable.length).toBeGreaterThan(0);

    const secret = "demo-test-simulated-secret-0123456789abcdef";
    const provider = createSimulatedProvider({ secret });
    const started = await startOnlinePayment(
      ctx,
      { invoiceIds: [overview.payable[0]!.id], idempotencyKey: randomUUID() },
      {
        database,
        clock,
        provider,
        baseUrl: "http://localhost:3000",
        limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 },
      },
    );
    expect(started.checkoutUrl).toBe(`/simulated-checkout/${started.paymentId}`);
    const body = new TextEncoder().encode(
      JSON.stringify({
        id: `sim_evt_${randomUUID()}`,
        type: "payment.succeeded",
        orgId,
        paymentId: started.paymentId,
        orderId: `sim_order_${started.paymentId}`,
        providerPaymentId: `sim_pay_${started.paymentId}`,
        amountPaise: overview.payable[0]!.duePaise,
      }),
    );
    const result = await handleWebhook(
      body,
      new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(secret, body) }),
      { provider, database, clock, log: { info: () => undefined, warn: () => undefined } },
    );
    expect(result.status).toBe("applied");
    const storage = createLocalStorage({
      dir: await mkdtemp(join(tmpdir(), "hostel-demo-rct-")),
      secret: "test-only-secret-0123456789abcdef-demo-pay",
    });
    const { fileName } = await receiptPdfUrl(
      ctx,
      { paymentId: started.paymentId },
      { database, clock, limits: LIMITS, storage },
    );
    expect(fileName).toMatch(/^RCT-\d{6}\.pdf$/);
    await assertPaymentInvariants({ orgId });
  });
});
