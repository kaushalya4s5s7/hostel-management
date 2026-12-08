import "server-only";
import { sql } from "drizzle-orm";
import { inList } from "../db/in-list";
import type { Transaction } from "../db/tenant";
import { AppError } from "../errors";

/*
 * Allocation of payments to invoices (spec F9.2). This file imports only the database layer, so
 * billing can call it (`applyCredit`, `releaseExcess`, `syncInvoiceStatus`) without a cycle.
 *
 * Lock order (spec "Lock order"): the resident row (the caller holds it), invoices in id order,
 * payments in id order, the receipt sequence last. Because every payment write starts by
 * locking the resident, two writers of one resident never interleave their later locks.
 *
 * An invoice's amount due = total + live adjustments - live allocations. Only `cycle`, `adhoc`
 * and `deposit` invoices are payable; an adjustment changes the invoice it adjusts.
 */

export interface PlannedAllocation {
  invoiceId: string;
  invoiceNumber: string;
  amountPaise: number;
}

/** A payable invoice with something still due (see `listOpenInvoices`). */
export interface OpenInvoice {
  id: string;
  number: string;
  dueDate: string;
  duePaise: number;
}

/**
 * The resident's payable invoices in a property with an amount due above 0, oldest due date
 * first (then number). A plain read: it takes no locks (a preview uses it).
 */
export async function listOpenInvoices(
  tx: Transaction,
  orgId: string,
  residentId: string,
  propertyId: string,
): Promise<OpenInvoice[]> {
  const { rows } = await tx.execute<{
    id: string;
    number: string;
    due_date: string;
    due: string;
  }>(sql`
    select i.id, i.number, i.due_date::text,
           (i.total_paise
             + coalesce((select sum(a.total_paise) from invoices a
                          where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                            and a.status <> 'void'), 0)
             - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                          where pa.invoice_id = i.id and pa.org_id = i.org_id
                            and pa.released_at is null), 0))::text as due
      from invoices i
     where i.org_id = ${orgId} and i.resident_id = ${residentId} and i.property_id = ${propertyId}
       and i.kind in ('cycle', 'adhoc', 'deposit') and i.status <> 'void'
     order by i.due_date, i.number`);
  return rows
    .map((row) => ({
      id: row.id,
      number: row.number,
      dueDate: row.due_date,
      duePaise: Number(row.due),
    }))
    .filter((invoice) => invoice.duePaise > 0);
}

/**
 * `listOpenInvoices`, with the resident's payable invoices of the property locked first, in id
 * order (spec "Lock order").
 */
export async function lockOpenInvoices(
  tx: Transaction,
  orgId: string,
  residentId: string,
  propertyId: string,
): Promise<OpenInvoice[]> {
  await tx.execute(sql`
    select id from invoices
     where org_id = ${orgId} and resident_id = ${residentId} and property_id = ${propertyId}
       and kind in ('cycle', 'adhoc', 'deposit') and status <> 'void'
     order by id for update`);
  return listOpenInvoices(tx, orgId, residentId, propertyId);
}

/** Splits an amount over open invoices: the picked ones first, then oldest due. Pure. */
export function splitAmount(
  open: readonly OpenInvoice[],
  amountPaise: number,
  invoiceIds: readonly string[] = [],
): { allocations: PlannedAllocation[]; creditPaise: number } {
  const picked = invoiceIds
    .map((id) => open.find((invoice) => invoice.id === id))
    .filter((invoice): invoice is OpenInvoice => invoice !== undefined);
  const ordered = [
    ...new Map([...picked, ...open].map((invoice) => [invoice.id, invoice])).values(),
  ];
  let remaining = amountPaise;
  const allocations: PlannedAllocation[] = [];
  for (const invoice of ordered) {
    if (remaining <= 0) break;
    const part = Math.min(remaining, invoice.duePaise);
    allocations.push({ invoiceId: invoice.id, invoiceNumber: invoice.number, amountPaise: part });
    remaining -= part;
  }
  return { allocations, creditPaise: remaining };
}

/**
 * Plans how `amountPaise` is applied: the picked invoices first, in the order given, then the
 * other open invoices oldest due date first. Each part is at most the invoice's amount due; what
 * is left is advance credit. Writes nothing; the caller inserts the rows with the payment.
 */
export async function planAllocation(
  tx: Transaction,
  input: {
    orgId: string;
    residentId: string;
    propertyId: string;
    amountPaise: number;
    invoiceIds?: readonly string[];
    /** A picked id that isn't one of the resident's open invoices here is `NOT_FOUND`. */
    strict?: boolean;
  },
): Promise<{ allocations: PlannedAllocation[]; creditPaise: number }> {
  const open = await lockOpenInvoices(tx, input.orgId, input.residentId, input.propertyId);
  if (input.strict) {
    for (const id of input.invoiceIds ?? []) {
      if (!open.some((invoice) => invoice.id === id)) {
        throw new AppError("NOT_FOUND", "We couldn't find that.");
      }
    }
  }
  return splitAmount(open, input.amountPaise, input.invoiceIds);
}

/** Writes the planned allocations of a payment and recomputes the invoices' statuses. */
export async function insertAllocations(
  tx: Transaction,
  orgId: string,
  paymentId: string,
  allocations: readonly PlannedAllocation[],
): Promise<void> {
  if (allocations.length === 0) return;
  const values = sql.join(
    allocations.map(
      (a) => sql`(${orgId}::uuid, ${paymentId}::uuid, ${a.invoiceId}::uuid, ${a.amountPaise})`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    insert into payment_allocations (org_id, payment_id, invoice_id, amount_paise)
    values ${values}`);
  await syncInvoiceStatus(
    tx,
    allocations.map((a) => a.invoiceId),
  );
}

/**
 * Makes each invoice's status follow its allocations (invariant 4): `issued` with nothing
 * allocated, `partially_paid` with something allocated and an amount due above 0, `paid` with
 * something allocated and nothing due. A void invoice and an adjustment keep theirs.
 */
export async function syncInvoiceStatus(
  tx: Transaction,
  invoiceIds: readonly string[],
): Promise<void> {
  if (invoiceIds.length === 0) return;
  await tx.execute(sql`
    update invoices i set status = c.wanted
      from (
        select x.id,
               case when x.allocated = 0 then 'issued'
                    when x.adjusted - x.allocated > 0 then 'partially_paid'
                    else 'paid' end as wanted
          from (
            select i2.id,
                   (i2.total_paise
                     + coalesce((select sum(a.total_paise) from invoices a
                                  where a.adjusts_invoice_id = i2.id and a.org_id = i2.org_id
                                    and a.status <> 'void'), 0)) as adjusted,
                   coalesce((select sum(pa.amount_paise) from payment_allocations pa
                              where pa.invoice_id = i2.id and pa.org_id = i2.org_id
                                and pa.released_at is null), 0) as allocated
              from invoices i2
             where ${inList(sql`i2.id::text`, invoiceIds)}
               and i2.kind in ('cycle', 'adhoc', 'deposit') and i2.status <> 'void'
          ) x
      ) c
     where i.id = c.id and i.status <> c.wanted`);
}

/**
 * Writes a settlement's dues offset onto the invoices it pays (review-round-1 AC15, ADR-033): an
 * unpaid deposit invoice first (it is cancelled against the deposit it would have funded), then
 * the other open invoices oldest due first, in every property of the resident. The rows carry
 * the settlement as their source and no payment; the settlement's ledger transaction is their
 * entry, so nothing is posted here. Statuses are recomputed, so a covered invoice ends `paid`.
 * What does not fit on an invoice (dues that are not on a payable invoice) stays in the ledger
 * only. Returns the paise written. The caller holds the resident's lock.
 */
export async function allocateSettlementOffset(
  tx: Transaction,
  input: { orgId: string; residentId: string; settlementId: string; amountPaise: number },
): Promise<number> {
  if (input.amountPaise <= 0) return 0;
  await tx.execute(sql`
    select id from invoices
     where org_id = ${input.orgId} and resident_id = ${input.residentId}
       and kind in ('cycle', 'adhoc', 'deposit') and status <> 'void'
     order by id for update`);
  const { rows } = await tx.execute<{ id: string; number: string; due: string }>(sql`
    select i.id, i.number,
           (i.total_paise
             + coalesce((select sum(a.total_paise) from invoices a
                          where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                            and a.status <> 'void'), 0)
             - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                          where pa.invoice_id = i.id and pa.org_id = i.org_id
                            and pa.released_at is null), 0))::text as due
      from invoices i
     where i.org_id = ${input.orgId} and i.resident_id = ${input.residentId}
       and i.kind in ('cycle', 'adhoc', 'deposit') and i.status <> 'void'
     order by (i.kind = 'deposit') desc, i.due_date, i.number`);
  const open = rows
    .map((row) => ({ id: row.id, number: row.number, dueDate: "", duePaise: Number(row.due) }))
    .filter((invoice) => invoice.duePaise > 0);
  const { allocations, creditPaise } = splitAmount(open, input.amountPaise);
  if (allocations.length === 0) return 0;
  const values = sql.join(
    allocations.map(
      (a) =>
        sql`(${input.orgId}::uuid, ${input.settlementId}::uuid, ${a.invoiceId}::uuid, ${a.amountPaise})`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    insert into payment_allocations (org_id, settlement_id, invoice_id, amount_paise)
    values ${values}`);
  await syncInvoiceStatus(
    tx,
    allocations.map((a) => a.invoiceId),
  );
  return input.amountPaise - creditPaise;
}

interface CreditSource {
  id: string;
  creditPaise: number;
}

/** Succeeded payments of the resident in the property that still hold credit, oldest first. */
async function creditSources(
  tx: Transaction,
  orgId: string,
  residentId: string,
  propertyId: string,
): Promise<CreditSource[]> {
  // Payments are locked in id order, after the invoices.
  await tx.execute(sql`
    select id from payments
     where org_id = ${orgId} and resident_id = ${residentId} and property_id = ${propertyId}
       and status = 'succeeded'
     order by id for update`);
  const { rows } = await tx.execute<{ id: string; credit: string }>(sql`
    select p.id,
           (p.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                                        where pa.payment_id = p.id and pa.org_id = p.org_id
                                          and pa.released_at is null), 0))::text as credit
      from payments p
     where p.org_id = ${orgId} and p.resident_id = ${residentId} and p.property_id = ${propertyId}
       and p.status = 'succeeded'
     order by p.created_at, p.id`);
  return rows
    .map((row) => ({ id: row.id, creditPaise: Number(row.credit) }))
    .filter((source) => source.creditPaise > 0);
}

/**
 * Applies the resident's advance credit in the property to their open invoices there (A110):
 * the oldest payment's credit first, to the oldest due invoice first. Credit never crosses
 * properties. Returns the paise applied. The caller holds the resident's lock.
 */
export async function applyCredit(
  tx: Transaction,
  orgId: string,
  residentId: string,
  propertyId: string,
): Promise<number> {
  const open = await lockOpenInvoices(tx, orgId, residentId, propertyId);
  if (open.length === 0) return 0;
  const sources = await creditSources(tx, orgId, residentId, propertyId);
  if (sources.length === 0) return 0;
  const rows: { paymentId: string; invoiceId: string; amountPaise: number }[] = [];
  let at = 0;
  for (const invoice of open) {
    let due = invoice.duePaise;
    while (due > 0 && at < sources.length) {
      const source = sources[at]!;
      const part = Math.min(due, source.creditPaise);
      rows.push({ paymentId: source.id, invoiceId: invoice.id, amountPaise: part });
      due -= part;
      source.creditPaise -= part;
      if (source.creditPaise === 0) at += 1;
    }
    if (at >= sources.length) break;
  }
  if (rows.length === 0) return 0;
  await tx.execute(sql`
    insert into payment_allocations (org_id, payment_id, invoice_id, amount_paise)
    values ${sql.join(
      rows.map(
        (r) => sql`(${orgId}::uuid, ${r.paymentId}::uuid, ${r.invoiceId}::uuid, ${r.amountPaise})`,
      ),
      sql`, `,
    )}`);
  await syncInvoiceStatus(tx, [...new Set(rows.map((r) => r.invoiceId))]);
  return rows.reduce((sum, r) => sum + r.amountPaise, 0);
}

/** The residents among `residentIds` that hold advance credit in the property: one query. */
export async function residentsWithCredit(
  tx: Transaction,
  orgId: string,
  propertyId: string,
  residentIds: readonly string[],
): Promise<string[]> {
  if (residentIds.length === 0) return [];
  const { rows } = await tx.execute<{ resident_id: string }>(sql`
    select p.resident_id
      from payments p
     where p.org_id = ${orgId} and p.property_id = ${propertyId} and p.status = 'succeeded'
       and ${inList(sql`p.resident_id::text`, residentIds)}
       and p.amount_paise > coalesce((select sum(pa.amount_paise) from payment_allocations pa
                                       where pa.payment_id = p.id and pa.org_id = p.org_id
                                         and pa.released_at is null), 0)
     group by p.resident_id`);
  return rows.map((row) => row.resident_id);
}

/**
 * When an invoice's adjusted total falls below what is allocated to it (a credit, a negative
 * adjustment, a voided late fee), releases the excess, newest allocation first, back to its
 * payment's advance credit (A111). A row is never deleted: it is marked released, and a part
 * that stays becomes a new row (keeping the original's date). Then the invoice's status is
 * recomputed. The caller applies credit again afterwards. Returns the paise released.
 */
export async function releaseExcess(
  tx: Transaction,
  invoiceId: string,
  release: { userId: string | null; reason: string },
): Promise<number> {
  const { rows: invoiceRows } = await tx.execute<{ org_id: string; adjusted: string }>(sql`
    select i.org_id,
           (i.total_paise + coalesce((select sum(a.total_paise) from invoices a
                                       where a.adjusts_invoice_id = i.id and a.org_id = i.org_id
                                         and a.status <> 'void'), 0))::text as adjusted
      from invoices i where i.id = ${invoiceId}`);
  const invoice = invoiceRows[0];
  if (!invoice) return 0;
  const { rows: live } = await tx.execute<{
    id: string;
    payment_id: string | null;
    settlement_id: string | null;
    amount: string;
    created_at: string;
  }>(sql`
    select id, payment_id, settlement_id, amount_paise::text as amount, created_at
      from payment_allocations
     where invoice_id = ${invoiceId} and released_at is null
     order by created_at desc, id desc for update`);
  const allocated = live.reduce((sum, row) => sum + Number(row.amount), 0);
  let excess = allocated - Number(invoice.adjusted);
  if (excess > 0) {
    const released = excess;
    for (const row of live) {
      if (excess <= 0) break;
      const amount = Number(row.amount);
      const take = Math.min(amount, excess);
      await tx.execute(sql`
        update payment_allocations
           set released_at = now(), released_by = ${release.userId}, release_reason = ${release.reason}
         where id = ${row.id}`);
      if (take < amount) {
        await tx.execute(sql`
          insert into payment_allocations
            (org_id, payment_id, settlement_id, invoice_id, amount_paise, created_at)
          values (${invoice.org_id}, ${row.payment_id}, ${row.settlement_id}, ${invoiceId},
                  ${amount - take}, ${row.created_at}::timestamptz)`);
      }
      excess -= take;
    }
    await syncInvoiceStatus(tx, [invoiceId]);
    return released;
  }
  await syncInvoiceStatus(tx, [invoiceId]);
  return 0;
}

/**
 * Releases every live allocation of a payment (a reversal), and recomputes the statuses of the
 * invoices they were on. Returns those invoices' ids. The caller holds the locks.
 */
export async function releaseAllOfPayment(
  tx: Transaction,
  paymentId: string,
  release: { userId: string | null; reason: string },
): Promise<string[]> {
  const { rows } = await tx.execute<{ invoice_id: string }>(sql`
    update payment_allocations
       set released_at = now(), released_by = ${release.userId}, release_reason = ${release.reason}
     where payment_id = ${paymentId} and released_at is null
    returning invoice_id`);
  const invoiceIds = [...new Set(rows.map((row) => row.invoice_id))];
  await syncInvoiceStatus(tx, invoiceIds);
  return invoiceIds;
}

/**
 * Billing's seam after an adjustment is issued or voided: the adjusted invoice may now be asking
 * for less (release the excess allocation, A111) or more, and the freed or waiting advance credit
 * is applied again at once (A110). The caller holds the resident's lock.
 */
export async function settleAfterAdjustment(
  tx: Transaction,
  invoice: { id: string; orgId: string; residentId: string; propertyId: string },
  actorUserId: string | null,
): Promise<void> {
  await releaseExcess(tx, invoice.id, { userId: actorUserId, reason: "invoice_lowered" });
  await applyCredit(tx, invoice.orgId, invoice.residentId, invoice.propertyId);
}
