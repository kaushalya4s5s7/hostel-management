import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createAdjustment, voidInvoice } from "@/server/billing";
import { handleLateFee } from "@/server/billing/latefee";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { runJobs } from "@/server/jobs";
import { appDatabaseUrl } from "../support/database";
import {
  assertBillingInvariants,
  auditCount,
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  LIMITS,
  linesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { database, pool, setSubscription } from "../support/inventory";

/**
 * The late fee (billing-05, AC19; spec "Late fee", A86): one job per cycle invoice, due at the
 * start of the day after the grace days in the property's time zone, issuing one `late_fee`
 * adjustment as the system, once, unless the invoice is void, fully credited or the organisation
 * is read-only or closed.
 */
const racePool = new Pool({ connectionString: appDatabaseUrl(), max: 6 });
const raceDatabase = drizzle({ client: racePool, schema });
afterAll(async () => {
  await racePool.end();
  await pool.end();
});

// A late fee of ₹200 with 5 days' grace; billing day 1. Issued 1 Feb, due 1 Feb: the fee applies
// from 7 Feb, so the job is due at the start of 7 Feb in India = 2027-02-06T18:30:00Z.
const DUE_AT = "2027-02-06T18:30:00.000Z";

async function lateSite(label: string, extra: { lateFeeRupees?: number } = {}) {
  const site = await billingSite(label, { beds: 2, graceDays: 5, lateFeeRupees: 200, ...extra });
  const { residentId } = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    from: "2027-02-01",
    ratePaise: 900_000,
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-02-01", clockOn("2027-02-01"));
  const invoice = (await invoicesOf(site.org, residentId)).find((i) => i.kind === "cycle")!;
  return { site, residentId, invoice };
}

type JobRow = {
  id: string;
  status: string;
  run_after: string;
  attempts: number;
};
async function lateFeeJobs(site: Site, invoiceId: string): Promise<JobRow[]> {
  return withTenant(
    site.org,
    async (tx) =>
      (
        await tx.execute<JobRow>(sql`
          select id, status, run_after::text, attempts from jobs
           where type = 'billing.late_fee' and payload->>'invoiceId' = ${invoiceId} order by created_at`)
      ).rows,
    database,
  );
}
const work = (site: Site, jobId: string, at: string) => {
  const clock = clockOn("2027-02-01");
  clock.set(at);
  return runJobs({
    budgetMs: 10_000,
    only: [jobId],
    orgId: site.org.orgId,
    clock,
    database,
    limits: LIMITS,
    services: { limits: LIMITS },
  });
};
const lateFeesOf = async (site: Site, invoiceId: string) =>
  (await invoicesOf(site.org)).filter(
    (i) => i.adjusts_invoice_id === invoiceId && i.adjustment_reason === "late_fee",
  );

describe("the late fee job (AC19)", () => {
  // AC19
  it("is enqueued with the invoice for the start of 7 Feb in the property's time zone, and does nothing a millisecond before", async () => {
    const { site, invoice } = await lateSite("lf-time");
    // The invoice carries the policy it was issued under.
    expect(invoice).toMatchObject({
      due_date: "2027-02-01",
      late_fee_paise: "20000",
      late_fee_from: "2027-02-07",
    });
    const [job] = await lateFeeJobs(site, invoice.id);
    expect(job).toMatchObject({ status: "queued" });
    expect(new Date(job!.run_after).toISOString()).toBe(DUE_AT);

    const early = await work(site, job!.id, "2027-02-06T18:29:59.999Z");
    expect(early).toEqual({ processed: 0, remaining: 0 });
    expect(await lateFeesOf(site, invoice.id)).toEqual([]);

    const onTime = await work(site, job!.id, DUE_AT);
    expect(onTime.processed).toBe(1);
    const [fee] = await lateFeesOf(site, invoice.id);
    expect(fee).toMatchObject({
      kind: "adjustment",
      total_paise: "20000",
      status: "issued",
      created_by: null,
      created_role: null,
    });
    const [line] = await linesOf(site.org, fee!.id);
    expect([line!.kind, line!.amount_paise]).toEqual(["late_fee", "20000"]);
    expect((await lateFeeJobs(site, invoice.id))[0]!.status).toBe("succeeded");
    await assertBillingInvariants(site.org);
  });

  // AC19
  it("audits invoice.late_fee_added with no actor and the job's id as its correlation id", async () => {
    const { site, invoice } = await lateSite("lf-audit");
    const [job] = await lateFeeJobs(site, invoice.id);
    await work(site, job!.id, DUE_AT);
    const rows = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{
          actor_user_id: string | null;
          actor_role: string | null;
          request_id: string;
          entity_id: string;
          property_id: string;
        }>(
          sql`select actor_user_id, actor_role, request_id, entity_id, property_id from audit_log where action = 'invoice.late_fee_added'`,
        ),
      database,
    );
    const [fee] = await lateFeesOf(site, invoice.id);
    expect(rows.rows).toEqual([
      {
        actor_user_id: null,
        actor_role: null,
        request_id: job!.id,
        entity_id: fee!.id,
        property_id: site.propertyId,
      },
    ]);
    expect(await auditCount(site.org, "invoice.late_fee_added")).toBe(1);
  });

  // AC19
  it("adds no second fee when the job runs again or is enqueued again, even under two concurrent executions", async () => {
    const { site, invoice } = await lateSite("lf-once");
    const [job] = await lateFeeJobs(site, invoice.id);
    await work(site, job!.id, DUE_AT);
    // The job is done; a second runner call finds nothing.
    expect((await work(site, job!.id, "2027-02-08T00:00:00Z")).processed).toBe(0);
    // Put it back in the queue by hand (a stuck retry): the handler sees the fee and adds none.
    await withTenant(
      site.org,
      (tx) => tx.execute(sql`update jobs set status = 'queued' where id = ${job!.id}`),
      database,
    );
    await work(site, job!.id, "2027-02-08T00:00:00Z");
    expect(await lateFeesOf(site, invoice.id)).toHaveLength(1);

    // Two executions at once, on separate connections, for a fresh invoice.
    const fresh = await lateSite("lf-once2");
    const [freshJob] = await lateFeeJobs(fresh.site, fresh.invoice.id);
    const record = {
      id: freshJob!.id,
      orgId: fresh.site.org.orgId,
      type: "billing.late_fee",
      payload: { invoiceId: fresh.invoice.id },
      attempts: 0,
    };
    const clock = clockOn("2027-02-08");
    await Promise.all(
      Array.from({ length: 4 }, () =>
        withTenant(
          fresh.site.org,
          (tx) =>
            handleLateFee(tx, record, {
              clock,
              deadline: Date.now() + 10_000,
              services: { limits: LIMITS },
            }),
          raceDatabase,
        ),
      ),
    );
    expect(await lateFeesOf(fresh.site, fresh.invoice.id)).toHaveLength(1);
    // And the database refuses a second live one from outside the services.
    await expect(
      withTenant(
        fresh.site.org,
        (tx) =>
          tx.execute(sql`
            insert into invoices (org_id, property_id, resident_id, number, kind, issue_date, due_date,
                                  total_paise, snapshot, adjusts_invoice_id, adjustment_reason)
            values (${fresh.site.org.orgId}, ${fresh.site.propertyId}, ${fresh.residentId}, 'INV-LF-DUP',
                    'adjustment', '2027-02-08', '2027-02-08', 0, '{}'::jsonb, ${fresh.invoice.id}, 'late_fee')`),
        raceDatabase,
      ),
    ).rejects.toMatchObject({ cause: { code: "23505", constraint: "invoices_late_fee_key" } });
    await assertBillingInvariants(fresh.site.org);
  });

  // AC19
  it("charges nothing on an invoice that is fully credited or void, and a void late fee is not charged again", async () => {
    const credited = await lateSite("lf-credit");
    const accountant = credited.site.org.ownerCtx;
    // Take the whole 9,000 off: the amount due is 0.
    const outcome = await createAdjustment(
      accountant,
      {
        invoiceId: credited.invoice.id,
        lineKind: "rent",
        amountPaise: -900_000,
        reason: "Waived",
        idempotencyKey: "credit-all-0001",
      },
      billDeps(clockOn("2027-02-02")),
    );
    expect(outcome.status).toBe("applied");
    const [creditedJob] = await lateFeeJobs(credited.site, credited.invoice.id);
    await work(credited.site, creditedJob!.id, DUE_AT);
    expect(await lateFeesOf(credited.site, credited.invoice.id)).toEqual([]);
    expect((await lateFeeJobs(credited.site, credited.invoice.id))[0]!.status).toBe("succeeded");

    const voided = await lateSite("lf-void");
    await voidInvoice(
      voided.site.org.ownerCtx,
      { invoiceId: voided.invoice.id, reason: "Entered twice" },
      billDeps(clockOn("2027-02-02")),
    );
    const [voidedJob] = await lateFeeJobs(voided.site, voided.invoice.id);
    await work(voided.site, voidedJob!.id, DUE_AT);
    expect(await lateFeesOf(voided.site, voided.invoice.id)).toEqual([]);

    // A late fee that was added by mistake can be voided; the finished job doesn't add another.
    const wrong = await lateSite("lf-wrong");
    const [wrongJob] = await lateFeeJobs(wrong.site, wrong.invoice.id);
    await work(wrong.site, wrongJob!.id, DUE_AT);
    const [fee] = await lateFeesOf(wrong.site, wrong.invoice.id);
    const done = await voidInvoice(
      wrong.site.org.ownerCtx,
      { invoiceId: fee!.id, reason: "Charged by mistake" },
      billDeps(clockOn("2027-02-08")),
    );
    expect(done.status).toBe("applied");
    await work(wrong.site, wrongJob!.id, "2027-02-09T00:00:00Z");
    expect((await lateFeesOf(wrong.site, wrong.invoice.id)).map((i) => i.status)).toEqual(["void"]);
    await assertBillingInvariants(wrong.site.org);
    await assertBillingInvariants(credited.site.org);
  });

  // AC19
  it("enqueues no job when the property's late fee is 0", async () => {
    const { site, invoice } = await lateSite("lf-zero", { lateFeeRupees: 0 });
    expect(await lateFeeJobs(site, invoice.id)).toEqual([]);
    expect(invoice).toMatchObject({ late_fee_paise: "0", late_fee_from: null });
    const jobs = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ n: string }>(
          sql`select count(*)::text as n from jobs where type = 'billing.late_fee'`,
        ),
      database,
    );
    expect(jobs.rows[0]!.n).toBe("0");
  });

  // AC19
  it("defers a read-only organisation's job by one day, then charges it after renewal; a closed one drops it", async () => {
    const { site, invoice } = await lateSite("lf-ro");
    const [job] = await lateFeeJobs(site, invoice.id);
    await setSubscription(site.org, { status: "read_only" });
    const first = await work(site, job!.id, DUE_AT);
    // Ran, found the organisation read-only and pushed itself a day on: nothing charged yet.
    expect(first.processed).toBe(1);
    expect(await lateFeesOf(site, invoice.id)).toEqual([]);
    const [deferred] = await lateFeeJobs(site, invoice.id);
    expect(deferred!.status).toBe("queued");
    expect(new Date(deferred!.run_after).toISOString()).toBe("2027-02-07T18:30:00.000Z");
    // Not before the day is up.
    expect((await work(site, job!.id, "2027-02-07T18:29:59Z")).processed).toBe(0);
    // Renewed: the next day's run charges it.
    await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
    expect((await work(site, job!.id, "2027-02-07T18:30:00Z")).processed).toBe(1);
    expect(await lateFeesOf(site, invoice.id)).toHaveLength(1);

    const closed = await lateSite("lf-closed");
    const [closedJob] = await lateFeeJobs(closed.site, closed.invoice.id);
    await setSubscription(closed.site.org, { status: "closed" });
    await work(closed.site, closedJob!.id, DUE_AT);
    expect(await lateFeesOf(closed.site, closed.invoice.id)).toEqual([]);
    expect((await lateFeeJobs(closed.site, closed.invoice.id))[0]!.status).toBe("succeeded");
  });
});
