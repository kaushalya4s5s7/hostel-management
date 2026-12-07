import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { issueAdhocInvoice } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import { recordOfflinePayment } from "@/server/payments/record";
import { billDeps, billingSite, clockOn, placeStay, type Site } from "./billing";
import { database, newStaff } from "./inventory";

/**
 * Setup shared by the payments tests (feature 6): a billing site with an accountant, residents
 * with checked-in stays, ad-hoc invoices of exact amounts and due dates, and
 * `assertPaymentInvariants` (spec AC22): the ledger, invoice and receipt rules, checked from the
 * data after every test and after the scripted month.
 */

export interface PaySite extends Site {
  accountant: AuthzCtx;
  accountantId: string;
}

/** A site that never lapses, with an accountant (every property). */
export async function paySite(label: string, beds = 6): Promise<PaySite> {
  const site = await billingSite(label, { beds });
  const staff = await newStaff(site.org, "accountant");
  return { ...site, accountant: staff.ctx, accountantId: staff.userId };
}

/** A resident with a checked-in stay from `from` (default early December 2026). */
export async function payResident(
  site: Site,
  bed = 0,
  from = "2026-12-01",
): Promise<{ residentId: string; stayId: string }> {
  return placeStay(site.org, { propertyId: site.propertyId, bedId: site.bedIds[bed]!, from });
}

/** The default clock of the payment tests: 10 December 2026, 09:30 in India. */
export const NOW = "2026-12-10";
export const payDeps = (date = NOW) => billDeps(clockOn(date));

/** An ad-hoc invoice of exactly `rupees` due on `dueDate`; returns its id and number. */
export async function adhoc(
  site: Site,
  residentId: string,
  rupees: number,
  dueDate: string,
  date = NOW,
): Promise<{ invoiceId: string; number: string }> {
  const issued = await issueAdhocInvoice(
    site.org.ownerCtx,
    {
      residentId,
      propertyId: site.propertyId,
      dueDate,
      lines: [{ kind: "fee", description: "Charge", amountPaise: rupees * 100 }],
      idempotencyKey: randomUUID(),
    },
    payDeps(date),
  );
  return { invoiceId: issued.invoiceId, number: issued.number };
}

/** Records an offline payment as the site's accountant. */
export async function pay(
  site: PaySite,
  residentId: string,
  rupees: number,
  extra: Record<string, unknown> = {},
  date = NOW,
) {
  return recordOfflinePayment(
    site.accountant,
    {
      residentId,
      propertyId: site.propertyId,
      amountPaise: rupees * 100,
      method: "cash",
      receivedOn: date,
      idempotencyKey: randomUUID(),
      ...extra,
    },
    payDeps(date),
  );
}

export type PaymentRow = {
  id: string;
  resident_id: string;
  property_id: string;
  method: string;
  status: string;
  amount_paise: string;
  received_on: string | null;
  receipt_number: string | null;
  snapshot: Record<string, unknown> | null;
  ledger_transaction_id: string | null;
  reference: string | null;
  recorded_by: string | null;
  reversed_at: Date | null;
  reverse_reason: string | null;
  proof_status: string | null;
  failure_code: string | null;
};

export async function paymentsOf(
  org: { orgId: string },
  residentId?: string,
): Promise<PaymentRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<PaymentRow>(sql`
          select id, resident_id, property_id, method, status, amount_paise::text,
                 received_on::text, receipt_number, snapshot, ledger_transaction_id, reference,
                 recorded_by, reversed_at, reverse_reason, proof_status, failure_code
            from payments
           where (${residentId ?? null}::uuid is null or resident_id = ${residentId ?? null})
           order by created_at, id`)
      ).rows,
    database,
  );
}

export type AllocationRow = {
  id: string;
  payment_id: string;
  invoice_id: string;
  amount_paise: string;
  released_at: Date | null;
  release_reason: string | null;
};

export async function allocationsOf(
  org: { orgId: string },
  filter: { invoiceId?: string; paymentId?: string } = {},
): Promise<AllocationRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<AllocationRow>(sql`
          select id, payment_id, invoice_id, amount_paise::text, released_at, release_reason
            from payment_allocations
           where (${filter.invoiceId ?? null}::uuid is null or invoice_id = ${filter.invoiceId ?? null})
             and (${filter.paymentId ?? null}::uuid is null or payment_id = ${filter.paymentId ?? null})
           order by created_at, id`)
      ).rows,
    database,
  );
}

/** The ledger entries of a payment's posting, `account amount` pairs. */
export async function ledgerOfPayment(org: { orgId: string }, paymentId: string) {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{
          transaction_id: string;
          type: string;
          account: string;
          amount_paise: string;
          reverses: string | null;
        }>(sql`
          select t.id as transaction_id, t.type, e.account, e.amount_paise::text,
                 t.reverses_transaction_id as reverses
            from ledger_transactions t join ledger_entries e on e.transaction_id = t.id
           where t.source_type = 'payment' and t.source_id = ${paymentId}
           order by t.created_at, t.id, e.id`)
      ).rows,
    database,
  );
}

export interface InvoiceMoney {
  id: string;
  number: string;
  status: string;
  total: number;
  adjusted: number;
  allocated: number;
  due: number;
}

/** An invoice's money as the data says it: adjusted total, live allocations, amount due. */
export async function invoiceMoney(
  org: { orgId: string },
  invoiceId: string,
): Promise<InvoiceMoney> {
  return withTenant(
    org,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        number: string;
        status: string;
        total: string;
        adjusted: string;
        allocated: string;
      }>(sql`
        select i.id, i.number, i.status, i.total_paise::text as total,
               (i.total_paise + coalesce((select sum(a.total_paise) from invoices a
                  where a.adjusts_invoice_id = i.id and a.status <> 'void'), 0))::text as adjusted,
               coalesce((select sum(pa.amount_paise) from payment_allocations pa
                  where pa.invoice_id = i.id and pa.released_at is null), 0)::text as allocated
          from invoices i where i.id = ${invoiceId}`);
      const row = rows[0]!;
      return {
        id: row.id,
        number: row.number,
        status: row.status,
        total: Number(row.total),
        adjusted: Number(row.adjusted),
        allocated: Number(row.allocated),
        due: Number(row.adjusted) - Number(row.allocated),
      };
    },
    database,
  );
}

/** A resident's dues: Σ `receivable` (negative: advance credit). */
export async function duesOf(org: { orgId: string }, residentId: string): Promise<number> {
  return withTenant(
    org,
    async (tx) =>
      Number(
        (
          await tx.execute<{ dues: string }>(sql`
            select coalesce(sum(amount_paise), 0)::text as dues from ledger_entries
             where account = 'receivable' and resident_id = ${residentId}`)
        ).rows[0]!.dues,
      ),
    database,
  );
}

/** A table's row count, for "nothing was written" checks. */
export async function paymentCounts(org: { orgId: string }) {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<Record<string, string>>(sql`
          select (select count(*) from payments)::text as payments,
                 (select count(*) from payment_allocations)::text as allocations,
                 (select count(*) from ledger_transactions)::text as ledger_transactions,
                 (select count(*) from audit_log)::text as audit_log,
                 (select count(*) from notifications)::text as notifications`)
      ).rows[0]!,
    database,
  );
}

/**
 * The rules of payments, invoices and the ledger, checked from the data (spec AC22, invariants 2
 * and 4): every ledger transaction sums to zero; per resident Σ `receivable` = Σ non-void invoice
 * totals (adjustments included) − Σ succeeded payments (a reversed one counts as received and
 * reversed); Σ live allocations per invoice ≤ its adjusted total and per payment ≤ its amount;
 * every payable invoice's status follows its allocations; deposit held per resident ≤ 0; each
 * succeeded or reversed payment has one gap-free receipt number and pending or failed ones none;
 * invoice lines sum to totals and invoice numbers are gap-free.
 */
export async function assertPaymentInvariants(org: { orgId: string }): Promise<void> {
  await withTenant(
    org,
    async (tx) => {
      const unbalanced = await tx.execute(sql`
        select transaction_id from ledger_entries group by transaction_id
        having sum(amount_paise) <> 0`);
      expect(unbalanced.rows).toEqual([]);

      const receivable = await tx.execute<{ resident_id: string; ledger: string; owed: string }>(
        sql`
        with led as (
          select resident_id, sum(amount_paise) as amount from ledger_entries
           where account = 'receivable' and resident_id is not null group by resident_id),
        inv as (
          select resident_id, sum(total_paise) as amount from invoices
           where status <> 'void' group by resident_id),
        pay as (
          select resident_id, sum(amount_paise) as amount from payments
           where status = 'succeeded' group by resident_id)
        select coalesce(led.resident_id, inv.resident_id, pay.resident_id) as resident_id,
               coalesce(led.amount, 0)::text as ledger,
               (coalesce(inv.amount, 0) - coalesce(pay.amount, 0))::text as owed
          from led full join inv on inv.resident_id = led.resident_id
                   full join pay on pay.resident_id = coalesce(led.resident_id, inv.resident_id)`,
      );
      for (const row of receivable.rows) {
        expect({ resident: row.resident_id, receivable: row.ledger }).toEqual({
          resident: row.resident_id,
          receivable: row.owed,
        });
      }

      const overInvoice = await tx.execute(sql`
        select i.id from invoices i
         where i.kind <> 'adjustment' and coalesce((select sum(pa.amount_paise) from payment_allocations pa
                          where pa.invoice_id = i.id and pa.released_at is null), 0)
             > i.total_paise + coalesce((select sum(a.total_paise) from invoices a
                          where a.adjusts_invoice_id = i.id and a.status <> 'void'), 0)`);
      expect(overInvoice.rows).toEqual([]);

      const overPayment = await tx.execute(sql`
        select p.id from payments p
         where coalesce((select sum(pa.amount_paise) from payment_allocations pa
                          where pa.payment_id = p.id and pa.released_at is null), 0) > p.amount_paise`);
      expect(overPayment.rows).toEqual([]);

      const liveOnUnpaid = await tx.execute(sql`
        select pa.id from payment_allocations pa join payments p on p.id = pa.payment_id
         where pa.released_at is null and p.status <> 'succeeded'`);
      expect(liveOnUnpaid.rows).toEqual([]);

      const wrongStatus = await tx.execute<{ id: string; status: string; wanted: string }>(sql`
        select x.id, x.status, x.wanted from (
          select i.id, i.status,
                 case when i.status = 'void' then 'void'
                      when coalesce(al.allocated, 0) = 0 then 'issued'
                      when i.total_paise + coalesce(adj.total, 0) - al.allocated > 0
                        then 'partially_paid'
                      else 'paid' end as wanted
            from invoices i
            left join (select invoice_id, sum(amount_paise) as allocated from payment_allocations
                        where released_at is null group by invoice_id) al on al.invoice_id = i.id
            left join (select adjusts_invoice_id, sum(total_paise) as total from invoices
                        where status <> 'void' group by adjusts_invoice_id) adj
                   on adj.adjusts_invoice_id = i.id
           where i.kind <> 'adjustment') x
         where x.status <> x.wanted`);
      expect(wrongStatus.rows).toEqual([]);

      const deposit = await tx.execute(sql`
        select resident_id from ledger_entries where account = 'deposit_liability'
         group by resident_id having sum(amount_paise) > 0`);
      expect(deposit.rows).toEqual([]);

      const receipts = await tx.execute<{ id: string }>(sql`
        select id from payments
         where (status in ('succeeded', 'reversed')) <> (receipt_number is not null)`);
      expect(receipts.rows).toEqual([]);
      const numbers = await tx.execute<{ n: string; max: string | null; next: string | null }>(
        sql`select count(receipt_number)::text as n,
                   max(substr(receipt_number, 5)::int)::text as max,
                   (select (next_number - 1)::text from receipt_sequences) as next
              from payments`,
      );
      const receiptRow = numbers.rows[0]!;
      expect(Number(receiptRow.n)).toBe(Number(receiptRow.max ?? 0));
      expect(Number(receiptRow.n)).toBe(Number(receiptRow.next ?? 0));

      const badLines = await tx.execute(sql`
        select i.id from invoices i
          left join invoice_lines l on l.invoice_id = i.id
         group by i.id, i.total_paise having coalesce(sum(l.amount_paise), 0) <> i.total_paise`);
      expect(badLines.rows).toEqual([]);
      const invoiceNumbers = await tx.execute<{ n: string; max: string | null }>(
        sql`select count(*)::text as n, max(substr(number, 5)::int)::text as max from invoices`,
      );
      expect(Number(invoiceNumbers.rows[0]!.n)).toBe(Number(invoiceNumbers.rows[0]!.max ?? 0));
    },
    database,
  );
}

/**
 * A succeeded online payment planted straight into the tables (until the online flow exists, and
 * for the cases that need one in a known state): the ledger transaction, the receipt and the row
 * in one transaction, allocated oldest due first.
 */
export async function plantOnlinePayment(
  site: Site,
  residentId: string,
  rupees: number,
): Promise<string> {
  const { randomUUID: uuid } = await import("node:crypto");
  const { insertAllocations } = await import("@/server/payments/allocate");
  const { settlePayment } = await import("@/server/payments/settle");
  const paymentId = uuid();
  await withTenant(
    site.org,
    async (tx) => {
      await tx.execute(
        sql`select id from residents where id = ${residentId} and org_id = ${site.org.orgId} for update`,
      );
      const settled = await settlePayment(
        tx,
        {
          id: paymentId,
          orgId: site.org.orgId,
          propertyId: site.propertyId,
          residentId,
          amountPaise: rupees * 100,
          method: "online",
          reference: null,
          providerPaymentId: `pay_${paymentId}`,
        },
        { strict: false, receivedOn: "2026-12-10", recordedBy: null },
      );
      await tx.execute(sql`
        insert into payments (id, org_id, property_id, resident_id, method, provider,
          provider_payment_id, status, amount_paise, received_on, receipt_number, snapshot,
          ledger_transaction_id, idempotency_key)
        values (${paymentId}, ${site.org.orgId}, ${site.propertyId}, ${residentId}, 'online',
          'simulated', ${`pay_${paymentId}`}, 'succeeded', ${rupees * 100}, '2026-12-10',
          ${settled.receiptNumber}, ${JSON.stringify(settled.snapshot)}::jsonb,
          ${settled.ledgerTransactionId}, ${uuid()})`);
      await insertAllocations(tx, site.org.orgId, paymentId, settled.allocations);
    },
    database,
  );
  return paymentId;
}

/**
 * A resident with a portal login, a 9,000 invoice and a started (pending) online payment through
 * the fake provider, with helpers to build and send signed events to the webhook handler.
 */
export async function pendingOnline(
  label: string,
  beforeStart: () => void = () => undefined,
  existing?: { site: PaySite; bed: number; rupees?: number },
) {
  const { newPortalResident } = await import("./allocation");
  const { handleWebhook, startOnlinePayment } = await import("@/server/payments/online");
  const { signSimulated, SIMULATED_SIGNATURE_HEADER } =
    await import("@/server/adapters/payments/simulated");
  const { FAKE_SECRET, fakeProvider } = await import("./payments-provider");
  const site = existing?.site ?? (await paySite(label, 8));
  const resident = await newPortalResident(site.org, "Online");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[existing?.bed ?? 0]!,
    residentId: resident.residentId,
    from: "2026-12-01",
  });
  const invoice = await adhoc(site, resident.residentId, existing?.rupees ?? 9000, "2027-01-01");
  const provider = fakeProvider();
  beforeStart();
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
    new TextEncoder().encode(
      JSON.stringify({
        id,
        type,
        orgId: site.org.orgId,
        paymentId: started.paymentId,
        orderId: `fake_order_${started.paymentId}`,
        providerPaymentId: `pay_${started.paymentId}`,
        amountPaise: (existing?.rupees ?? 9000) * 100,
        ...extra,
      }),
    );
  const send = (raw: Uint8Array) =>
    handleWebhook(
      raw,
      new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(FAKE_SECRET, raw) }),
      {
        provider,
        database,
        clock: payDeps().clock,
        log: { info: () => undefined, warn: () => undefined },
      },
    );
  return { site, resident, invoice, started, event, send, provider };
}
