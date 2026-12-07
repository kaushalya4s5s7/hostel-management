import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import {
  listReconciliation,
  reconciliationCounts,
  RECONCILIATION_KINDS,
  type ReconciliationKind,
} from "@/server/payments/reconciliation";
import { syncProviderSettlements } from "@/server/payments/settlements";
import { LIMITS } from "../support/billing";
import { addProperty } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import { adhoc, pay, payDeps, payResident, pendingOnline } from "../support/payments";
import { fakeProvider } from "../support/payments-provider";

/**
 * The reconciliation lists (payments-and-ledger-05, AC21; F9 AC "unmatched money is flagged"):
 * one example of each of the seven kinds, each under its own list and nothing else, every tile
 * equal to its list, "not settled" only after SETTLEMENT_EXPECTED_DAYS (a fake clock either side
 * of the millisecond), and the property scope respected.
 */
afterAll(() => pool.end());

const DAYS = 3;
const DAY_MS = 86_400_000;

async function build() {
  const unsettled = await pendingOnline("recon");
  const site = unsettled.site;
  await unsettled.send(unsettled.event("payment.succeeded"));
  const matched = await pendingOnline("recon", undefined, { site, bed: 1 });
  await matched.send(matched.event("payment.succeeded"));
  const errored = await pendingOnline("recon", undefined, { site, bed: 2 });
  await errored.send(errored.event("payment.succeeded", { amountPaise: 1 }));

  // A settlement with a wrong net, matched automatically; and one that names no payment.
  const provider = fakeProvider();
  provider.settlements = [
    {
      settlementRef: "s1",
      providerPaymentId: `pay_${matched.started.paymentId}`,
      grossPaise: 900_000,
      feePaise: 1_000,
      taxPaise: 180,
      netPaise: 123,
      settledOn: "2026-12-08",
      notesOrgId: null,
    },
    {
      settlementRef: "s2",
      providerPaymentId: "pay_nobody",
      grossPaise: 5_000,
      feePaise: 0,
      taxPaise: 0,
      netPaise: 5_000,
      settledOn: "2026-12-08",
      notesOrgId: site.org.orgId,
    },
  ];
  await syncProviderSettlements(
    site.accountant,
    { from: "2026-12-08", to: "2026-12-10" },
    { ...payDeps("2026-12-10"), provider },
  );

  // Advance credit: an overpayment; duplicates: two small payments with one reference.
  const rich = await payResident(site, 3);
  await adhoc(site, rich.residentId, 100, "2027-01-01");
  await pay(site, rich.residentId, 500);
  const twice = await payResident(site, 4);
  await adhoc(site, twice.residentId, 5000, "2027-01-01");
  await pay(site, twice.residentId, 100, { method: "bank_transfer", reference: "UTR-DUP-1" });
  await pay(site, twice.residentId, 100, { method: "bank_transfer", reference: "UTR-DUP-1" });

  // A claim waiting for review.
  const claimant = await payResident(site, 5);
  const claimId = randomUUID();
  await withTenant(
    site.org,
    (tx) =>
      tx.execute(sql`
        insert into payments (id, org_id, property_id, resident_id, method, status, amount_paise,
          received_on, reference, proof_status, idempotency_key)
        values (${claimId}, ${site.org.orgId}, ${site.propertyId}, ${claimant.residentId},
          'upi_offline', 'pending', 7000, '2026-12-09', 'UTR-CLAIM', 'pending', ${randomUUID()})`),
    database,
  );
  const [ledgerAt] = (
    await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ at: string }>(sql`
          select lt.created_at::text as at from payments p
            join ledger_transactions lt on lt.id = p.ledger_transaction_id
           where p.id = ${unsettled.started.paymentId}`),
      database,
    )
  ).rows;
  return {
    site,
    unsettled: unsettled.started.paymentId,
    matched: matched.started.paymentId,
    errored: errored.started.paymentId,
    claimId,
    succeededAt: new Date(ledgerAt!.at),
  };
}

const deps = (at: Date) => ({
  ...payDeps(),
  clock: fakeClock(at),
  limits: { ...LIMITS, SETTLEMENT_EXPECTED_DAYS: DAYS },
});

async function lists(ctx: Parameters<typeof reconciliationCounts>[0], d: ReturnType<typeof deps>) {
  const out = {} as Record<ReconciliationKind, Awaited<ReturnType<typeof listReconciliation>>>;
  for (const kind of RECONCILIATION_KINDS) out[kind] = await listReconciliation(ctx, { kind }, d);
  return out;
}

describe("reconciliation (AC21)", () => {
  // AC21
  it("lists one example of each kind under its own list and nothing else, tile = list", async () => {
    const f = await build();
    const d = deps(new Date(f.succeededAt.getTime() + DAYS * DAY_MS + 1));
    const counts = await reconciliationCounts(f.site.accountant, d);
    const all = await lists(f.site.accountant, d);
    for (const kind of RECONCILIATION_KINDS) {
      expect(counts[kind], kind).toBe(all[kind].total);
      expect(all[kind].rows.length, kind).toBe(all[kind].total);
    }
    expect(all.unsettled.rows.map((r) => r.paymentId)).toEqual([f.unsettled]);
    expect(all.unmatched_settlements.rows.map((r) => r.detail)).toEqual([
      expect.stringContaining("pay_nobody"),
    ]);
    expect(all.net_mismatch.rows.map((r) => r.paymentId)).toEqual([f.matched]);
    expect(all.event_errors.rows.map((r) => [r.paymentId, r.detail])).toEqual([
      [f.errored, "AMOUNT_MISMATCH"],
    ]);
    expect(all.claims.rows.map((r) => r.paymentId)).toEqual([f.claimId]);
    expect(all.advance_credit.rows).toHaveLength(1);
    expect(all.advance_credit.rows[0]!.amountPaise).toBe(40_000);
    expect(all.duplicates.rows).toHaveLength(2);
    expect(new Set(all.duplicates.rows.map((r) => r.detail.split(" ")[1]))).toEqual(
      new Set(["UTR-DUP-1"]),
    );
  });

  // AC21
  it("lists a succeeded online payment only after SETTLEMENT_EXPECTED_DAYS without a settlement", async () => {
    const f = await build();
    const edge = f.succeededAt.getTime() + DAYS * DAY_MS;
    const before = await reconciliationCounts(f.site.accountant, deps(new Date(edge - 1)));
    expect(before.unsettled).toBe(0);
    const exactly = await reconciliationCounts(f.site.accountant, deps(new Date(edge)));
    expect(exactly.unsettled).toBe(0);
    const after = await reconciliationCounts(f.site.accountant, deps(new Date(edge + 1)));
    expect(after.unsettled).toBe(1);
  });

  // AC21
  it("respects the property scope: an accountant scoped to another property sees none, one scoped to this property sees all but the unscoped settlements", async () => {
    const f = await build();
    const other = await addProperty(f.site, "REC2");
    const d = deps(new Date(f.succeededAt.getTime() + DAYS * DAY_MS + 1));
    const elsewhere = await newStaff(f.site.org, "accountant", [other.propertyId]);
    const nothing = await reconciliationCounts(elsewhere.ctx, d);
    expect(Object.values(nothing).every((n) => n === 0)).toBe(true);
    const here = await newStaff(f.site.org, "accountant", [f.site.propertyId]);
    const some = await reconciliationCounts(here.ctx, d);
    const full = await reconciliationCounts(f.site.accountant, d);
    expect(some).toEqual({ ...full, unmatched_settlements: 0 });
    const warden = await newStaff(f.site.org, "warden");
    await expect(reconciliationCounts(warden.ctx, d)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
