import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postTransaction, reverseTransaction } from "@/server/ledger";
import { withTenant } from "@/server/db/tenant";
import {
  billingSite,
  clockOn,
  invoicesOf,
  ledgerOf,
  linesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { database, pool } from "../support/inventory";

/**
 * The database enforces invariants 2 and 3 whatever the code does (billing-02, AC12), as `app_rw`
 * inside `withTenant` and bypassing the services: an issued invoice never changes (only the void
 * fields and the set-once PDF markers), its lines are append-only and sum to its total, and the
 * ledger is append-only with every transaction summing to zero, reversed at most once.
 */
afterAll(() => pool.end());

let site: Site;
let invoiceId: string;
let lineId: string;
let transactionId: string;
let residentId: string;

beforeAll(async () => {
  site = await billingSite("immut", { beds: 2 });
  const stay = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    from: "2027-01-01",
    depositPaise: 200_000,
  });
  residentId = stay.residentId;
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const cycle = (await invoicesOf(site.org)).find((i) => i.kind === "cycle")!;
  invoiceId = cycle.id;
  lineId = (await linesOf(site.org, invoiceId))[0]!.id;
  transactionId = (await ledgerOf(site.org, invoiceId))[0]!.transaction_id;
});

const run = (statement: ReturnType<typeof sql>) =>
  withTenant(site.org, (tx) => tx.execute(statement), database);

describe("an issued invoice never changes (AC12)", () => {
  // AC12
  it.each([
    ["total_paise", sql`total_paise = total_paise + 1`],
    ["number", sql`number = 'INV-HACKED'`],
    ["kind", sql`kind = 'adhoc'`],
    ["snapshot", sql`snapshot = '{}'::jsonb`],
    ["due_date", sql`due_date = due_date + 1`],
    ["issue_date", sql`issue_date = issue_date + 1`],
    ["period_start", sql`period_start = period_start + 1`],
    ["late_fee_paise", sql`late_fee_paise = 5`],
  ])("refuses an update of %s", async (_column, set) => {
    await expect(
      run(sql`update invoices set ${set} where id = ${invoiceId}`),
    ).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });

  // AC12: the trigger judges what changed, not what was written.
  it("allows an update that changes nothing", async () => {
    await expect(
      run(sql`update invoices set total_paise = total_paise where id = ${invoiceId}`),
    ).resolves.toBeDefined();
  });

  // AC12
  it("allows the void fields together, once, and nothing after", async () => {
    const other = await billingSite("immut2", { beds: 1 });
    await placeStay(other.org, {
      propertyId: other.propertyId,
      bedId: other.bedIds[0]!,
      from: "2027-01-01",
    });
    await runCycle(
      other.org,
      other.org.ownerCtx,
      other.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const [target] = await invoicesOf(other.org);
    const doIn = (statement: ReturnType<typeof sql>) =>
      withTenant(other.org, (tx) => tx.execute(statement), database);

    // A void needs who, when and why.
    await expect(
      doIn(sql`update invoices set status = 'void' where id = ${target!.id}`),
    ).rejects.toMatchObject({
      cause: { code: expect.stringMatching(/^(23514|42501)$/) },
    });
    // The void fields can't change without a void.
    await expect(
      doIn(sql`update invoices set void_reason = 'sneaky' where id = ${target!.id}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });

    await doIn(sql`
      update invoices set status = 'void', voided_at = now(), voided_by = ${other.org.ownerId},
                          void_reason = 'entered twice' where id = ${target!.id}`);
    const [voided] = await invoicesOf(other.org);
    expect(voided!.status).toBe("void");

    // A void invoice stays void and its reason stays.
    await expect(
      doIn(sql`update invoices set status = 'issued' where id = ${target!.id}`),
    ).rejects.toMatchObject({
      cause: { code: expect.stringMatching(/^(23514|42501)$/) },
    });
    await expect(
      doIn(sql`update invoices set void_reason = 'another' where id = ${target!.id}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    // The total never changed through all of it.
    expect(voided!.total_paise).toBe(target!.total_paise);
  });

  // AC12
  it("lets the PDF markers be set once and refuses a change", async () => {
    const other = await billingSite("immut3", { beds: 1 });
    await placeStay(other.org, {
      propertyId: other.propertyId,
      bedId: other.bedIds[0]!,
      from: "2027-01-01",
    });
    await runCycle(
      other.org,
      other.org.ownerCtx,
      other.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    const [target] = await invoicesOf(other.org);
    const doIn = (statement: ReturnType<typeof sql>) =>
      withTenant(other.org, (tx) => tx.execute(statement), database);
    await doIn(sql`update invoices set pdf_stored_at = now() where id = ${target!.id}`);
    await expect(
      doIn(
        sql`update invoices set pdf_stored_at = now() + interval '1 day' where id = ${target!.id}`,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      doIn(sql`update invoices set pdf_stored_at = null where id = ${target!.id}`),
    ).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    // The void PDF marker is its own, also set once.
    await doIn(sql`update invoices set void_pdf_stored_at = now() where id = ${target!.id}`);
    await expect(
      doIn(sql`update invoices set void_pdf_stored_at = null where id = ${target!.id}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  // AC12
  it("refuses to delete or truncate an invoice, even for the table owner's trigger", async () => {
    await expect(run(sql`delete from invoices where id = ${invoiceId}`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await expect(run(sql`truncate invoices`)).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

describe("invoice lines are append-only and sum to the total (AC12)", () => {
  // AC12
  it("refuses to update, delete or truncate a line", async () => {
    await expect(
      run(sql`update invoice_lines set amount_paise = 1 where id = ${lineId}`),
    ).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await expect(run(sql`delete from invoice_lines where id = ${lineId}`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await expect(run(sql`truncate invoice_lines`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });

  // AC12
  it("fails at commit when a line is added to an already committed invoice", async () => {
    await expect(
      run(sql`
        insert into invoice_lines (org_id, invoice_id, kind, description, amount_paise, position)
        values (${site.org.orgId}, ${invoiceId}, 'fee', 'Sneaked in', 100, 99)`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    expect((await linesOf(site.org, invoiceId)).map((l) => l.position)).toEqual([0]);
  });

  // AC12
  it("fails at commit when an invoice's lines don't sum to its total, and when it has none for a total", async () => {
    const insertInvoice = (total: number, withLine: boolean) =>
      withTenant(
        site.org,
        async (tx) => {
          const { rows } = await tx.execute<{ id: string }>(sql`
            insert into invoices (org_id, property_id, resident_id, number, kind, issue_date,
                                  due_date, total_paise, snapshot)
            values (${site.org.orgId}, ${site.propertyId}, ${residentId},
                    ${`INV-T-${total}-${withLine}`}, 'adhoc', '2027-01-01', '2027-01-01',
                    ${total}, '{}'::jsonb) returning id`);
          if (withLine) {
            await tx.execute(sql`
              insert into invoice_lines (org_id, invoice_id, kind, description, amount_paise, position)
              values (${site.org.orgId}, ${rows[0]!.id}, 'fee', 'Fee', 500, 0)`);
          }
        },
        database,
      );
    await expect(insertInvoice(600, true)).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(insertInvoice(500, false)).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(insertInvoice(500, true)).resolves.toBeUndefined();
  });

  // AC12: a negative total is for an adjustment only.
  it("refuses a negative total on any kind but an adjustment", async () => {
    await expect(
      run(sql`
        insert into invoices (org_id, property_id, resident_id, number, kind, issue_date, due_date,
                              total_paise, snapshot)
        values (${site.org.orgId}, ${site.propertyId}, ${residentId}, 'INV-NEG', 'adhoc',
                '2027-01-01', '2027-01-01', -1, '{}'::jsonb)`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});

describe("the ledger is append-only and balanced (AC12)", () => {
  // AC12
  it("refuses to update, delete or truncate a ledger transaction or entry", async () => {
    await expect(
      run(sql`update ledger_transactions set memo = 'x' where id = ${transactionId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      run(sql`delete from ledger_transactions where id = ${transactionId}`),
    ).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await expect(
      run(
        sql`update ledger_entries set amount_paise = amount_paise + 1 where transaction_id = ${transactionId}`,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(
      run(sql`delete from ledger_entries where transaction_id = ${transactionId}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(run(sql`truncate ledger_entries`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
    await expect(run(sql`truncate ledger_transactions`)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });

  // AC12
  it("fails at commit when a transaction's entries don't sum to zero", async () => {
    await expect(
      run(sql`
        with t as (
          insert into ledger_transactions (org_id, resident_id, type, source_type, source_id)
          values (${site.org.orgId}, ${residentId}, 'charge', 'test', gen_random_uuid()) returning id)
        insert into ledger_entries (org_id, transaction_id, resident_id, account, amount_paise)
        select ${site.org.orgId}, t.id, ${residentId}, 'receivable', 100 from t`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    // The service refuses before the database has to.
    await expect(
      withTenant(
        site.org,
        (tx) =>
          postTransaction(tx, {
            orgId: site.org.orgId,
            residentId,
            type: "charge",
            source: { type: "test", id: transactionId },
            createdBy: null,
            entries: [
              { account: "receivable", amountPaise: 100 },
              { account: "revenue_rent", amountPaise: -99 },
            ],
          }),
        database,
      ),
    ).rejects.toThrow(/sum to 1/);
  });

  // AC12
  it("refuses an entry of amount 0", async () => {
    await expect(
      run(sql`
        with t as (
          insert into ledger_transactions (org_id, resident_id, type, source_type, source_id)
          values (${site.org.orgId}, ${residentId}, 'charge', 'test', gen_random_uuid()) returning id)
        insert into ledger_entries (org_id, transaction_id, account, amount_paise)
        select ${site.org.orgId}, t.id, 'receivable', 0 from t`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  // AC12
  it("reverses a transaction exactly once", async () => {
    const reverse = () =>
      withTenant(
        site.org,
        (tx) => reverseTransaction(tx, site.org.orgId, transactionId, { createdBy: null }),
        database,
      );
    const reversal = await reverse();
    expect(reversal).toBeTruthy();
    const entries = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ account: string; amount_paise: string; reverses: string }>(sql`
          select e.account, e.amount_paise::text, t.reverses_transaction_id as reverses
            from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
           where t.id = ${reversal} order by e.id`),
      database,
    );
    expect(entries.rows.every((r) => r.reverses === transactionId)).toBe(true);
    const original = (await ledgerOf(site.org, invoiceId)).filter(
      (e) => e.transaction_id === transactionId,
    );
    expect(entries.rows.map((r) => [r.account, r.amount_paise]).sort()).toEqual(
      original.map((e) => [e.account, String(-Number(e.amount_paise))]).sort(),
    );
    await expect(reverse()).rejects.toMatchObject({ cause: { code: "23505" } });
  });
});
