import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { billChunk, loadPropertyContext } from "@/server/billing/engine";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { recordOfflinePayment } from "@/server/payments/record";
import { appDatabaseUrl } from "../support/database";
import { billDeps, clockOn, invoicesOf, placeStay } from "../support/billing";
import { pool } from "../support/inventory";
import {
  adhoc,
  allocationsOf,
  assertPaymentInvariants,
  paymentsOf,
  payResident,
  paySite,
} from "../support/payments";

/**
 * Invariant 4 under concurrency (payments-and-ledger-01, AC5): concurrent payments for one
 * resident on separate connections, and payments racing a cycle-run chunk, leave the allocations
 * within the invoice totals and the payment amounts, statuses that match, gap-free receipt
 * numbers, balanced ledger transactions, and no deadlock.
 */
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

describe("concurrent payments (AC5)", () => {
  // AC5
  it("five concurrent payments for one resident (more than the dues) stay within every limit", async () => {
    const s = await paySite("pay-conc", 4);
    const r = await payResident(s, 0);
    await adhoc(s, r.residentId, 3000, "2027-01-01");
    await adhoc(s, r.residentId, 4000, "2027-02-01");
    const deps = { ...billDeps(clockOn("2026-12-10")), database: raceDatabase };

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) =>
        recordOfflinePayment(
          s.accountant,
          {
            residentId: r.residentId,
            propertyId: s.propertyId,
            amountPaise: (2000 + index * 500) * 100,
            method: "cash",
            receivedOn: "2026-12-10",
            idempotencyKey: randomUUID(),
          },
          deps,
        ),
      ),
    );
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    const payments = await paymentsOf(s.org, r.residentId);
    expect(payments).toHaveLength(5);
    expect(payments.map((p) => p.receipt_number).sort()).toEqual([
      "RCT-000001",
      "RCT-000002",
      "RCT-000003",
      "RCT-000004",
      "RCT-000005",
    ]);
    // 2,000 + 2,500 + 3,000 + 3,500 + 4,000 = 15,000 against 7,000 due: 8,000 of advance credit.
    const live = (await allocationsOf(s.org)).filter((a) => !a.released_at);
    expect(live.reduce((sum, a) => sum + Number(a.amount_paise), 0)).toBe(700_000);
    await assertPaymentInvariants(s.org);
  });

  // AC5
  it("two concurrent payments and a cycle-run chunk billing the same resident do not deadlock", async () => {
    const s = await paySite("pay-conc-run", 4);
    const stay = await placeStay(s.org, {
      propertyId: s.propertyId,
      bedId: s.bedIds[0]!,
      from: "2027-01-01",
      depositPaise: 300_000,
    });
    await adhoc(s, stay.residentId, 1000, "2027-01-20", "2026-12-20");
    const clock = clockOn("2027-01-01");
    const deps = { ...billDeps(clock), database: raceDatabase };

    const pays = Array.from({ length: 2 }, (_, index) =>
      recordOfflinePayment(
        s.accountant,
        {
          residentId: stay.residentId,
          propertyId: s.propertyId,
          amountPaise: (4000 + index * 1000) * 100,
          method: "cash",
          receivedOn: "2027-01-01",
          idempotencyKey: randomUUID(),
        },
        deps,
      ),
    );
    const run = withTenant(
      s.org,
      async (tx) => {
        const property = await loadPropertyContext(tx, s.org.orgId, s.propertyId);
        return billChunk(
          tx,
          {
            property,
            periodStart: "2027-01-01",
            actor: { userId: s.org.ownerId, role: "owner" },
            runId: null,
            jobId: null,
            now: clock.now(),
          },
          [stay.residentId],
        );
      },
      raceDatabase,
    );
    const outcomes = await Promise.allSettled([...pays, run]);
    expect(outcomes.map((o) => o.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(
      (await invoicesOf(s.org, stay.residentId)).filter((i) => i.kind === "cycle"),
    ).toHaveLength(1);
    await assertPaymentInvariants(s.org);
  });
});
