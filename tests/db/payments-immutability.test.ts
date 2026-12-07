import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { database, pool } from "../support/inventory";
import {
  adhoc,
  allocationsOf,
  assertPaymentInvariants,
  pay,
  paymentsOf,
  payResident,
  paySite,
} from "../support/payments";

/**
 * Invariants 2 and 4 held by the database (payments-and-ledger-01, AC6): as `app_rw` inside
 * `withTenant`, bypassing the services, a payment cannot be rewritten, moved outside its state
 * machine or deleted, an allocation is only ever released (once), and the ledger stays
 * append-only.
 */
afterAll(() => pool.end());

/** The SQLSTATE of a statement run as app_rw in the organisation, or "ok". */
async function stateOf(org: { orgId: string }, statement: ReturnType<typeof sql>): Promise<string> {
  try {
    await withTenant(org, (tx) => tx.execute(statement), database);
    return "ok";
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? "unknown";
  }
}

describe("payment immutability (AC6)", () => {
  // AC6
  it("refuses changes to a payment's amount, resident, property, method, receipt number or snapshot", async () => {
    const s = await paySite("pay-imm");
    const r = await payResident(s, 0);
    const other = await payResident(s, 1);
    await adhoc(s, r.residentId, 1000, "2027-01-01");
    const first = await pay(s, r.residentId, 600);
    const second = await pay(s, other.residentId, 100);
    const id = first.paymentId;
    const refused = "42501";
    expect(await stateOf(s.org, sql`update payments set amount_paise = 1 where id = ${id}`)).toBe(
      refused,
    );
    expect(
      await stateOf(
        s.org,
        sql`update payments set resident_id = ${other.residentId} where id = ${id}`,
      ),
    ).toBe(refused);
    expect(
      await stateOf(s.org, sql`update payments set method = 'bank_transfer' where id = ${id}`),
    ).toBe(refused);
    expect(
      await stateOf(s.org, sql`update payments set receipt_number = 'RCT-009999' where id = ${id}`),
    ).toBe(refused);
    expect(
      await stateOf(s.org, sql`update payments set snapshot = '{}'::jsonb where id = ${id}`),
    ).toBe(refused);
    expect(await stateOf(s.org, sql`update payments set note = 'edited' where id = ${id}`)).toBe(
      refused,
    );
    expect(first.receiptNumber).not.toBe(second.receiptNumber);
    await assertPaymentInvariants(s.org);
  });

  // AC6
  it("refuses a status outside the state machine and any delete", async () => {
    const s = await paySite("pay-imm-status");
    const r = await payResident(s, 0);
    const done = await pay(s, r.residentId, 100);
    const id = done.paymentId;
    // succeeded -> pending, and succeeded -> failed, are not transitions.
    expect(
      await stateOf(s.org, sql`update payments set status = 'pending' where id = ${id}`),
    ).not.toBe("ok");
    expect(
      await stateOf(s.org, sql`update payments set status = 'failed' where id = ${id}`),
    ).not.toBe("ok");
    // succeeded -> reversed needs when and why.
    expect(
      await stateOf(s.org, sql`update payments set status = 'reversed' where id = ${id}`),
    ).toBe("23514");
    expect(
      await stateOf(
        s.org,
        sql`update payments set status = 'reversed', reversed_at = now(), reverse_reason = 'x' where id = ${id}`,
      ),
    ).toBe("ok");
    // reversed -> succeeded is never allowed.
    expect(
      await stateOf(s.org, sql`update payments set status = 'succeeded' where id = ${id}`),
    ).toBe("23514");
    expect(await stateOf(s.org, sql`delete from payments where id = ${id}`)).toBe("42501");
    expect(await stateOf(s.org, sql`truncate payments`)).toBe("42501");
    const [row] = await paymentsOf(s.org, r.residentId);
    expect(row!.status).toBe("reversed");
  });

  // AC6
  it("refuses a duplicate receipt number or idempotency key and a non-positive allocation", async () => {
    const s = await paySite("pay-imm-unique");
    const r = await payResident(s, 0);
    const invoice = await adhoc(s, r.residentId, 1000, "2027-01-01");
    const first = await pay(s, r.residentId, 100);
    const [payment] = await paymentsOf(s.org, r.residentId);
    const insert = (receipt: string, key: string) =>
      sql`insert into payments (org_id, property_id, resident_id, method, status, amount_paise,
            received_on, receipt_number, snapshot, ledger_transaction_id, idempotency_key)
          values (${s.org.orgId}, ${s.propertyId}, ${r.residentId}, 'cash', 'succeeded', 100,
            '2026-12-10', ${receipt}, '{}'::jsonb, ${payment!.ledger_transaction_id}, ${key})`;
    expect(await stateOf(s.org, insert(payment!.receipt_number!, "other-key-0001"))).toBe("23505");
    const { rows } = await withTenant(
      s.org,
      (tx) => tx.execute<{ idempotency_key: string }>(sql`select idempotency_key from payments`),
      database,
    );
    expect(await stateOf(s.org, insert("RCT-000777", rows[0]!.idempotency_key))).toBe("23505");
    for (const amount of [0, -5]) {
      expect(
        await stateOf(
          s.org,
          sql`insert into payment_allocations (org_id, payment_id, invoice_id, amount_paise)
              values (${s.org.orgId}, ${first.paymentId}, ${invoice.invoiceId}, ${amount})`,
        ),
      ).toBe("23514");
    }
  });

  // AC6
  it("releases an allocation once, never deletes or rewrites it, and the ledger stays append-only", async () => {
    const s = await paySite("pay-imm-alloc");
    const r = await payResident(s, 0);
    const invoice = await adhoc(s, r.residentId, 1000, "2027-01-01");
    await pay(s, r.residentId, 500);
    const [allocation] = await allocationsOf(s.org, { invoiceId: invoice.invoiceId });
    const id = allocation!.id;
    expect(
      await stateOf(s.org, sql`update payment_allocations set amount_paise = 1 where id = ${id}`),
    ).toBe("42501");
    expect(await stateOf(s.org, sql`delete from payment_allocations where id = ${id}`)).toBe(
      "42501",
    );
    expect(await stateOf(s.org, sql`truncate payment_allocations`)).toBe("42501");
    expect(
      await stateOf(
        s.org,
        sql`update payment_allocations set released_at = now() where id = ${id}`,
      ),
    ).toBe("23514");
    expect(
      await stateOf(
        s.org,
        sql`update payment_allocations set released_at = now(), release_reason = 'test' where id = ${id}`,
      ),
    ).toBe("ok");
    // Un-releasing, or releasing again, is refused.
    expect(
      await stateOf(
        s.org,
        sql`update payment_allocations set released_at = null, release_reason = null where id = ${id}`,
      ),
    ).toBe("42501");
    expect(
      await stateOf(
        s.org,
        sql`update payment_allocations set release_reason = 'again' where id = ${id}`,
      ),
    ).toBe("42501");
    expect(await stateOf(s.org, sql`delete from ledger_entries`)).toBe("42501");
    expect(await stateOf(s.org, sql`update ledger_transactions set memo = 'x'`)).toBe("42501");
  });
});
