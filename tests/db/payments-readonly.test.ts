import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { submitPaymentClaim } from "@/server/payments/claims";
import { startOnlinePayment } from "@/server/payments/online";
import { getOwnPayments } from "@/server/payments/portal";
import { listPayments } from "@/server/payments";
import { clockOn, codeOf, LIMITS } from "../support/billing";
import { database, pool, setSubscription } from "../support/inventory";
import { payDeps, paymentsOf, pendingOnline } from "../support/payments";

/**
 * Payments in a read-only or closed organisation (payments-and-ledger-06, AC24; F17.3): staff and
 * residents can't write, lists still read, and money the provider has already taken is still
 * recorded: a verified webhook for a payment started earlier is applied, and so is its expiry job.
 */
afterAll(() => pool.end());

describe("a read-only organisation (AC24)", () => {
  // AC24
  it("refuses a resident's start and claim, still lists payments, and still applies a webhook and the expiry job", async () => {
    const f = await pendingOnline("ro-pay");
    const second = await pendingOnline("ro-pay", undefined, { site: f.site, bed: 1 });
    await setSubscription(f.site.org, { status: "read_only" });
    const ctx = { ...f.resident.ctx, subscriptionStatus: "read_only" as const };
    const deps = {
      ...payDeps(),
      limits: { ...LIMITS, ONLINE_PAYMENT_EXPIRY_MINUTES: 30, PAYMENT_CLAIMS_MAX_PENDING: 3 },
    };
    expect(await codeOf(startOnlinePayment(ctx, { idempotencyKey: randomUUID() }, deps))).toBe(
      "ORG_READ_ONLY",
    );
    expect(
      await codeOf(
        submitPaymentClaim(
          ctx,
          {
            amountPaise: 100,
            method: "cash",
            paidOn: "2026-12-09",
            proofDocumentId: randomUUID(),
            idempotencyKey: randomUUID(),
          },
          deps,
        ),
      ),
    ).toBe("ORG_READ_ONLY");

    // Reads still work.
    const owner = { ...f.site.org.ownerCtx, subscriptionStatus: "read_only" as const };
    expect((await listPayments(owner, {}, deps)).total).toBe(2);
    expect((await getOwnPayments(ctx, deps)).payments.length).toBe(1);

    // The provider has taken the money: the verified webhook is applied all the same.
    expect((await f.send(f.event("payment.succeeded"))).status).toBe("applied");
    expect((await paymentsOf(f.site.org, f.resident.residentId))[0]!.status).toBe("succeeded");

    // And the expiry job of the other payment still runs.
    const clock = clockOn("2026-12-10");
    clock.set("2026-12-10T05:00:00.000Z");
    const jobId = (
      await withTenant(
        second.site.org,
        (tx) =>
          tx.execute<{ id: string }>(
            sql`select id from jobs where type = 'payments.expire_online' and payload->>'paymentId' = ${second.started.paymentId}`,
          ),
        database,
      )
    ).rows[0]!.id;
    await runJobs({
      budgetMs: 10_000,
      only: [jobId],
      orgId: second.site.org.orgId,
      clock,
      database,
      limits: LIMITS,
      services: { limits: LIMITS },
    });
    const expired = (await paymentsOf(second.site.org, second.resident.residentId))[0]!;
    expect(expired).toMatchObject({ status: "failed", failure_code: "EXPIRED" });
  });
});
