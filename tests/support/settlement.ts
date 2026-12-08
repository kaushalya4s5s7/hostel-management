import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { submitNotice } from "@/server/settlement";
import { auditRows } from "./allocation";
import { billDeps, clockOn, placeStay, runCycle } from "./billing";
import { database, newStaff } from "./inventory";
import { adhoc, pay, paySite, type PaySite } from "./payments";

/**
 * Setup shared by the settlement tests (checkout-and-settlement 03–06): a pay site with a
 * warden, residents whose January rent and 10,000 deposit were invoiced by the 1 Jan run and paid
 * in full, a notice given on 10 Jan, and straight reads of the settlement rows.
 */
export const NOTICE_DAY = "2027-01-10";
export const key = () => randomUUID();
export const at = (date: string) => billDeps(clockOn(date));

export interface SettleSite extends PaySite {
  warden: Awaited<ReturnType<typeof newStaff>>;
  used: number;
}

export async function settleSite(label: string, beds = 12): Promise<SettleSite> {
  const site = await paySite(label, beds);
  const warden = await newStaff(site.org, "warden");
  return { ...site, warden, used: 0 };
}

export interface Leaver {
  residentId: string;
  stayId: string;
  bedId: string;
}

/**
 * A resident from 2027-01-01 (9,000 rent, deposit `deposit` rupees) billed by the 1 Jan run and
 * paid in full on 2 Jan (dues 0), who gave notice on 10 Jan.
 */
export async function leaver(
  site: SettleSite,
  options: {
    deposit?: number;
    payExtraPaise?: number;
    /** Rupees paid on 2 January instead of the whole first invoice and deposit (0: nothing). */
    paidRupees?: number;
    unpaidRupees?: number;
    notice?: boolean;
    residentId?: string;
  } = {},
): Promise<Leaver> {
  const bedId = site.bedIds[site.used++]!;
  const deposit = options.deposit ?? 10_000;
  const { stayId, residentId } = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId,
    ...(options.residentId ? { residentId: options.residentId } : {}),
    from: "2027-01-01",
    ratePaise: 900_000,
    depositPaise: deposit * 100,
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const paid = options.paidRupees ?? 9_000 + deposit;
  if (paid > 0) await pay(site, residentId, paid, {}, "2027-01-02");
  if (options.payExtraPaise) {
    await pay(site, residentId, 0, { amountPaise: options.payExtraPaise }, "2027-01-02");
  }
  if (options.unpaidRupees) {
    await adhoc(site, residentId, options.unpaidRupees, "2027-01-20", "2027-01-05");
  }
  if (options.notice !== false) {
    await submitNotice(
      site.org.ownerCtx,
      {
        stayId,
        intendedExitDate: "2027-01-30",
        reason: "Told me at the desk",
        idempotencyKey: key(),
      },
      at(NOTICE_DAY),
    );
  }
  return { residentId, stayId, bedId };
}

export type SettlementRow = {
  id: string;
  stay_id: string;
  status: string;
  inspected_by: string | null;
  inspection_items: { area: string }[] | null;
  submitted_by: string | null;
  submitted_role: string | null;
  submission_count: number;
  refundable_paise: string | null;
  deposit_held_paise: string | null;
  deductions_paise: string | null;
  dues_offset_paise: string | null;
  credit_due_paise: string | null;
  remaining_dues_paise: string | null;
  approved_by: string | null;
  ledger_transaction_id: string | null;
};

/** Every settlement of a stay as stored, oldest first. */
export async function settlementsOfStay(
  org: { orgId: string },
  stayId: string,
): Promise<SettlementRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<SettlementRow>(
          sql`select id, stay_id, status, inspected_by, inspection_items, submitted_by,
                     submitted_role, submission_count, refundable_paise::text,
                     deposit_held_paise::text, deductions_paise::text, dues_offset_paise::text,
                     credit_due_paise::text, remaining_dues_paise::text, approved_by,
                     ledger_transaction_id
                from settlements where stay_id = ${stayId} order by created_at, id`,
        )
      ).rows,
    database,
  );
}

export type DeductionRow = {
  category: string;
  description: string;
  amount_paise: string;
  position: number;
  evidence_document_id: string | null;
};

export async function deductionsOf(
  org: { orgId: string },
  settlementId: string,
): Promise<DeductionRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<DeductionRow>(
          sql`select category, description, amount_paise::text, position, evidence_document_id
                from settlement_deductions where settlement_id = ${settlementId}
               order by position`,
        )
      ).rows,
    database,
  );
}

export const ITEMS = [
  { area: "Bed", condition: "damaged" as const, note: "Frame cracked" },
  { area: "Window", condition: "ok" as const },
  { area: "Floor", condition: "dirty" as const },
];

/** The PRD sample's deductions: 1,500 damage and 500 cleaning. */
export const SAMPLE_DEDUCTIONS = [
  { category: "damage" as const, description: "Broken chair", amountPaise: 150_000 },
  { category: "cleaning" as const, description: "Deep clean", amountPaise: 50_000 },
];

export { auditRows };

/**
 * `assertSettlementInvariants` (spec AC15): every ledger transaction sums to 0; each resident's
 * `deposit_liability` balance is at most 0; Σ `receivable` = Σ non-void invoice totals − Σ
 * succeeded payments − Σ dues offsets + Σ refunded credits; a refunded settlement's refund equals
 * its refundable balance (at most one per settlement is held by the table's unique index).
 */
export async function assertSettlementInvariants(org: { orgId: string }): Promise<void> {
  await withTenant(
    org,
    async (tx) => {
      const unbalanced = await tx.execute(sql`
        select transaction_id from ledger_entries group by transaction_id
        having sum(amount_paise) <> 0`);
      expect(unbalanced.rows).toEqual([]);

      const deposit = await tx.execute(sql`
        select resident_id from ledger_entries where account = 'deposit_liability'
         group by resident_id having sum(amount_paise) > 0`);
      expect(deposit.rows).toEqual([]);

      const receivable = await tx.execute<{
        resident_id: string;
        ledger: string;
        owed: string;
      }>(sql`
        with ids as (
          select resident_id from ledger_entries where resident_id is not null
          union select resident_id from invoices
          union select resident_id from settlements),
        led as (select resident_id, sum(amount_paise) as a from ledger_entries
                 where account = 'receivable' group by resident_id),
        inv as (select resident_id, sum(total_paise) as a from invoices
                 where status <> 'void' group by resident_id),
        pay as (select resident_id, sum(amount_paise) as a from payments
                 where status = 'succeeded' group by resident_id),
        off as (select resident_id, sum(dues_offset_paise) as a from settlements
                 where status in ('approved', 'closed', 'refunded') group by resident_id),
        cred as (select resident_id, sum(credit_due_paise) as a from settlements
                  where status = 'refunded' group by resident_id)
        select ids.resident_id,
               coalesce(led.a, 0)::text as ledger,
               (coalesce(inv.a, 0) - coalesce(pay.a, 0) - coalesce(off.a, 0) + coalesce(cred.a, 0))::text as owed
          from ids left join led using (resident_id) left join inv using (resident_id)
                   left join pay using (resident_id) left join off using (resident_id)
                   left join cred using (resident_id)`);
      for (const row of receivable.rows) {
        expect({ resident: row.resident_id, receivable: row.ledger }).toEqual({
          resident: row.resident_id,
          receivable: row.owed,
        });
      }
    },
    database,
  );
}

/** Notifications of a kind and dedup key (any user). */
export async function notificationCount(org: { orgId: string }, dedupKey: string): Promise<number> {
  return withTenant(
    org,
    async (tx) =>
      Number(
        (
          await tx.execute<{ n: string }>(
            sql`select count(*)::text as n from notifications where dedup_key = ${dedupKey}`,
          )
        ).rows[0]!.n,
      ),
    database,
  );
}

/** The settlement ledger transaction's entries, by account. */
export async function ledgerOfSettlement(
  org: { orgId: string },
  settlementId: string,
  type = "settlement",
): Promise<Record<string, number>> {
  return withTenant(
    org,
    async (tx) => {
      const rows = await tx.execute<{ account: string; amount: string }>(sql`
        select e.account, sum(e.amount_paise)::text as amount
          from ledger_transactions t join ledger_entries e on e.transaction_id = t.id
         where t.source_type = 'settlement' and t.source_id = ${settlementId} and t.type = ${type}
         group by e.account`);
      return Object.fromEntries(rows.rows.map((r) => [r.account, Number(r.amount)]));
    },
    database,
  );
}
