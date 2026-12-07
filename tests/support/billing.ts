import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { ZodError } from "zod";
import { AppError } from "@/server/errors";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { startCycleRun } from "@/server/billing";
import { CYCLE_RUN_JOB, failRunOfDeadJob, handleCycleRun } from "@/server/billing/runs";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import type { AuthzCtx } from "@/server/identity/authorize";
import { runJobs } from "@/server/jobs";
import { registerJob, type JobHandler } from "@/server/jobs/registry";
import { moreBeds, newBigOrg, newProperty, newResident } from "./allocation";
import { database, setSubscription, type Org } from "./inventory";

/**
 * Setup shared by the billing tests (feature 5): an organisation on an active subscription with
 * a property, residents with checked-in stays at given dates (written straight into `stays`,
 * the way allocation leaves them), a way to run a cycle run to the end with a fake clock, and
 * `assertBillingInvariants`: the ledger and invoice rules, checked from the data.
 */

export const LIMITS = {
  BILLING_CHUNK_SIZE: 500,
  GRACE_DAYS: 7,
  APPROVAL_THRESHOLD_PAISE: 2_500_000,
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  JOB_MAX_ATTEMPTS: 5,
  JOB_BATCH_SECONDS: 40,
  JOB_KICK_SECONDS: 10,
};

/** A clock at 09:30 in India on the given date, so "today" there is that date. */
export function clockOn(date: string): FakeClock {
  return fakeClock(`${date}T04:00:00Z`);
}

export function billDeps(clock: FakeClock = clockOn("2027-01-01"), limits = LIMITS) {
  return { database, clock, limits };
}

export interface Site {
  org: Org;
  propertyId: string;
  roomTypeId: string;
  bedIds: string[];
}

/** An organisation that never lapses, with one property of `beds` beds. */
export async function billingSite(
  label: string,
  extra: { billingDay?: number; graceDays?: number; lateFeeRupees?: number; beds?: number } = {},
): Promise<Site> {
  const org = await newBigOrg(label);
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  const { beds = 6, ...policy } = extra;
  const property = await newProperty(org, "BIL1", beds, policy);
  return {
    org,
    propertyId: property.propertyId,
    roomTypeId: property.roomTypeId,
    bedIds: property.bedIds,
  };
}

export async function addProperty(site: Site, code: string, extra = {}, beds = 4) {
  return newProperty(site.org, code, beds, extra);
}

export { moreBeds, newResident };

export interface StayOptions {
  propertyId: string;
  bedId: string;
  residentId?: string;
  /** The arrival date, which is also the billing start. */
  from: string;
  ratePaise?: number;
  depositPaise?: number;
  cycle?: "monthly" | "quarterly" | "semester" | "annual";
  /** The first day after the stay: an ended stay. */
  to?: string;
  previousStayId?: string;
  status?: "active" | "ended" | "cancelled";
  kind?: "stay" | "hold";
  /** An expected arrival: never checked in. */
  expected?: boolean;
}

/** A stay row as allocation leaves it after check-in (or a hold, an arrival, a cancelled stay). */
export async function placeStay(
  org: Org | { orgId: string },
  options: StayOptions,
): Promise<{ stayId: string; residentId: string }> {
  const residentId = options.residentId ?? (await newResident(org as Org));
  const kind = options.kind ?? "stay";
  const status = options.status ?? (options.to ? "ended" : "active");
  const checkedIn = kind === "stay" && !options.expected && status !== "cancelled";
  const stayId = await withTenant(
    org,
    async (tx) => {
      const [row] = await tx
        .insert(schema.stays)
        .values({
          orgId: org.orgId,
          propertyId: options.propertyId,
          residentId,
          bedId: options.bedId,
          kind,
          status,
          period: `[${options.from},${options.to ?? ""})`,
          holdExpiresAt: kind === "hold" ? new Date(Date.now() + 86_400_000) : null,
          monthlyRatePaise: kind === "hold" ? null : (options.ratePaise ?? 900_000),
          depositPaise: kind === "hold" ? null : (options.depositPaise ?? 0),
          billingCycle: kind === "hold" ? null : (options.cycle ?? "monthly"),
          billingStart: checkedIn ? options.from : null,
          checkedInAt: checkedIn ? new Date(`${options.from}T05:00:00Z`) : null,
          previousStayId: options.previousStayId ?? null,
        })
        .returning({ id: schema.stays.id });
      return row!.id;
    },
    database,
  );
  return { stayId, residentId };
}

/** Starts a run and works its job to the end (or a budget) with the given clock. */
export async function runCycle(
  org: { orgId: string },
  ctx: AuthzCtx,
  propertyId: string,
  periodStart: string,
  clock: FakeClock,
  limits = LIMITS,
) {
  const started = await startCycleRun(
    ctx,
    { propertyId, periodStart },
    { database, clock, limits },
  );
  if (started.jobId) {
    await runJobs({
      budgetMs: 60_000,
      only: [started.jobId],
      orgId: org.orgId,
      clock,
      database,
      limits,
      services: { limits },
    });
  }
  return started;
}

export type InvoiceRow = {
  id: string;
  number: string;
  kind: string;
  status: string;
  resident_id: string;
  property_id: string;
  stay_id: string | null;
  period_start: string | null;
  issue_date: string;
  due_date: string;
  total_paise: string;
  snapshot: Record<string, unknown>;
  late_fee_paise: string;
  late_fee_from: string | null;
  adjusts_invoice_id: string | null;
  adjustment_reason: string | null;
  created_by: string | null;
  created_role: string | null;
};

export async function invoicesOf(
  org: { orgId: string },
  residentId?: string,
): Promise<InvoiceRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<InvoiceRow>(sql`
          select id, number, kind, status, resident_id, property_id, stay_id, period_start::text,
                 issue_date::text, due_date::text, total_paise::text, snapshot, late_fee_paise::text,
                 late_fee_from::text, adjusts_invoice_id, adjustment_reason, created_by, created_role
            from invoices
           where (${residentId ?? null}::uuid is null or resident_id = ${residentId ?? null})
           order by number`)
      ).rows,
    database,
  );
}

export type LineRow = {
  id: string;
  invoice_id: string;
  kind: string;
  description: string;
  amount_paise: string;
  stay_id: string | null;
  stay_charge_id: string | null;
  period_from: string | null;
  period_to: string | null;
  capped: boolean;
  position: number;
};

export async function linesOf(org: Org, invoiceId: string): Promise<LineRow[]> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<LineRow>(sql`
          select id, invoice_id, kind, description, amount_paise::text, stay_id, stay_charge_id,
                 period_from::text, period_to::text, capped, position
            from invoice_lines where invoice_id = ${invoiceId} order by position`)
      ).rows,
    database,
  );
}

export async function ledgerOf(org: Org, invoiceId: string) {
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
           where t.source_type = 'invoice' and t.source_id = ${invoiceId}
           order by t.created_at, t.id, e.id`)
      ).rows,
    database,
  );
}

export async function auditCount(org: Org, action: string): Promise<number> {
  return withTenant(
    org,
    async (tx) =>
      Number(
        (
          await tx.execute<{ n: string }>(
            sql`select count(*)::text as n from audit_log where action = ${action}`,
          )
        ).rows[0]!.n,
      ),
    database,
  );
}

/**
 * The rules of invoices and the ledger, checked from the data (spec "Integrity"): every ledger
 * transaction sums to zero; per resident Σ ledger `receivable` equals Σ non-void invoice totals;
 * every invoice's lines sum to its total; invoice numbers are gap-free from INV-000001.
 */
export async function assertBillingInvariants(org: { orgId: string }): Promise<void> {
  await withTenant(
    org,
    async (tx) => {
      const unbalanced = await tx.execute(sql`
        select transaction_id from ledger_entries group by transaction_id
        having sum(amount_paise) <> 0`);
      expect(unbalanced.rows).toEqual([]);

      const receivable = await tx.execute<{
        resident_id: string;
        ledger: string;
        invoiced: string;
      }>(sql`
        with led as (
          select resident_id, sum(amount_paise) as amount from ledger_entries
           where account = 'receivable' group by resident_id),
        inv as (
          select resident_id, sum(total_paise) as amount from invoices
           where status <> 'void' group by resident_id)
        select coalesce(led.resident_id, inv.resident_id) as resident_id,
               coalesce(led.amount, 0)::text as ledger, coalesce(inv.amount, 0)::text as invoiced
          from led full join inv on inv.resident_id = led.resident_id`);
      for (const row of receivable.rows) {
        expect({ resident: row.resident_id, receivable: row.ledger }).toEqual({
          resident: row.resident_id,
          receivable: row.invoiced,
        });
      }

      const badLines = await tx.execute(sql`
        select i.id from invoices i
          left join invoice_lines l on l.invoice_id = i.id
         group by i.id, i.total_paise having coalesce(sum(l.amount_paise), 0) <> i.total_paise`);
      expect(badLines.rows).toEqual([]);

      const numbers = await tx.execute<{ n: string; max: string | null; next: string | null }>(sql`
        select count(*)::text as n,
               max(substr(number, 5)::int)::text as max,
               (select (next_number - 1)::text from invoice_sequences) as next
          from invoices`);
      const row = numbers.rows[0]!;
      expect(Number(row.n)).toBe(Number(row.max ?? 0));
      expect(Number(row.n)).toBe(Number(row.next ?? 0));
    },
    database,
  );
}

/**
 * Puts a wrapper around the cycle run's real handler (the registry hook of the tests: make a
 * chunk throw, slow it down, watch its progress). Returns the function that puts the real one
 * back; call it in `afterEach`.
 */
export function wrapCycleHandler(wrap: (real: JobHandler) => JobHandler): () => void {
  registerJob(CYCLE_RUN_JOB, wrap(handleCycleRun), { onDead: failRunOfDeadJob });
  return () => registerJob(CYCLE_RUN_JOB, handleCycleRun, { onDead: failRunOfDeadJob });
}

export type RunRow = {
  id: string;
  status: string;
  pass: number;
  cursor_resident_id: string | null;
  residents_examined: number;
  invoices_issued: number;
  credits_issued: number;
  total_paise: string;
  last_error: string | null;
  job_id: string | null;
  finished_at: Date | null;
};

export async function runRow(org: { orgId: string }, runId: string): Promise<RunRow> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<RunRow>(sql`
          select id, status, pass, cursor_resident_id, residents_examined, invoices_issued,
                 credits_issued, total_paise::text, last_error, job_id, finished_at
            from cycle_runs where id = ${runId}`)
      ).rows[0]!,
    database,
  );
}

/** Row counts of the tables a read must not touch (billing writes, audit, jobs). */
export async function billingRowCounts(org: { orgId: string }) {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<Record<string, string>>(sql`
          select (select count(*) from cycle_runs)::text as cycle_runs,
                 (select count(*) from invoices)::text as invoices,
                 (select count(*) from invoice_lines)::text as invoice_lines,
                 (select count(*) from ledger_transactions)::text as ledger_transactions,
                 (select count(*) from audit_log)::text as audit_log,
                 (select count(*) from jobs)::text as jobs,
                 (select count(*) from billing_settings)::text as billing_settings`)
      ).rows[0]!,
    database,
  );
}

/** The error code a service call fails with, a validation (Zod) failure included; "ok" if none. */
export async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (error === null) return "ok";
  if (error instanceof ZodError) return "VALIDATION_FAILED";
  if (!(error instanceof AppError)) throw error;
  return error.code;
}
