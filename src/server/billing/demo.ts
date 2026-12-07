import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { addDays } from "@/lib/billing/dates";
import { periodContaining } from "@/lib/billing/periods";
import { propertyDate } from "@/lib/dates";
import { systemClock, type Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { cycleRuns, invoiceCorrections, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { runJobs } from "../jobs";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import {
  billChunk,
  issueInvoice,
  loadPropertyContext,
  nextResidentIds,
  LATE_FEE_JOB,
} from "./engine";
import type { ChunkData } from "./types";

/*
 * Demo billing for the demo organisation (spec billing AC25, ADR-017): on DEMO-1, through the real
 * engine, three completed cycle runs that bracket the demo resident's transfer: the period
 * before the transfer's, the period it fell in (billed as it stood the day before, so the days
 * after the transfer were billed to the old bed), and the one after (which credits them and bills
 * the new bed). In the first half of a month these are the months before last, last month and this
 * month; in the second half, last month, this month and the next (a run may start up to the next
 * period start). It also leaves deposit invoices, a prorated first invoice, one manual
 * adjustment below the approval threshold, one correction waiting for approval and one late fee.
 * Direct writes under `withTenant`, as app_rw under RLS, all by the system (no actor), like the
 * other demo seeds: no per-row audit beyond the invoices' own. Idempotent: a property that has
 * runs is left alone.
 */

export interface DemoBillingSite {
  orgId: string;
}

export interface DemoBillingResult {
  runsCreated: number;
  invoicesIssued: number;
}

/** Demo corrections are found by these keys, so a repeat seed finds them. */
const ADJUSTMENT_KEY = "demo-billing-adjustment";
const PENDING_KEY = "demo-billing-pending";
const DEMO_LATE_FEE_PAISE = 20_000;

/** What a run on `date` would have seen: stays that began later don't exist yet, and a stay that
 * ended after `date` was still going. */
function asAt(date: string) {
  return (data: ChunkData) => {
    for (const [residentId, list] of data.stays) {
      const known = list.filter((stay) => stay.billingStart <= date);
      for (const stay of known) {
        if (stay.end !== null && stay.end > date) stay.end = null;
      }
      data.stays.set(residentId, known);
    }
  };
}

export async function seedDemoBilling(
  database: Database,
  site: DemoBillingSite,
  clock: Clock = systemClock,
  limits: { JOB_MAX_ATTEMPTS?: number; GRACE_DAYS?: number } = {},
): Promise<DemoBillingResult> {
  const orgId = site.orgId;
  const maxAttempts = limits.JOB_MAX_ATTEMPTS ?? env().JOB_MAX_ATTEMPTS;
  const now = clock.now();

  const done = await withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      if (!row) return null;
      const [existing] = await tx
        .select({ id: cycleRuns.id })
        .from(cycleRuns)
        .where(eq(cycleRuns.propertyId, row.id))
        .limit(1);
      if (existing) return null;
      const people = await tx.execute<{ role: string; user_id: string }>(sql`
        select role, user_id from memberships
         where org_id = ${orgId} and status = 'active' and role in ('owner', 'accountant')
         order by created_at`);
      const owner = people.rows.find((p) => p.role === "owner")?.user_id;
      const accountant = people.rows.find((p) => p.role === "accountant")?.user_id ?? owner;
      if (!owner || !accountant) return null;

      // A late fee policy, so the demo shows one (and later runs snapshot it).
      await tx.execute(sql`
        update properties set late_fee_paise = ${DEMO_LATE_FEE_PAISE}, updated_at = ${now.toISOString()}
         where id = ${row.id} and late_fee_paise = 0`);
      const property = await loadPropertyContext(tx, orgId, row.id);
      const today = propertyDate(now, property.timezone);

      // The demo resident's transfer: where the old stay ended (or two weeks ago when none).
      const moved = await tx.execute<{ ended: string }>(sql`
        select upper(s.period)::text as ended
          from stays s join stays n on n.previous_stay_id = s.id and n.org_id = s.org_id
         where s.org_id = ${orgId} and s.property_id = ${property.id} and s.status = 'ended'
         order by s.period limit 1`);
      const transferred = moved.rows[0]?.ended ?? addDays(today, -14);
      const rules = {
        cycle: "monthly" as const,
        billingDay: property.billingDay,
        cycleStartMonth: property.cycleStartMonth,
      };
      const during = periodContaining(addDays(transferred, -1), rules);
      const before = periodContaining(addDays(during.start, -1), rules);
      const plan = [
        { period: before.start, date: before.start, now: new Date(`${before.start}T04:00:00Z`) },
        {
          period: during.start,
          date: addDays(transferred, -1),
          now: new Date(`${addDays(transferred, -1)}T04:00:00Z`),
        },
        { period: during.end, date: today, now },
      ];

      let invoicesIssued = 0;
      const firstInvoices: Record<string, string[]> = {};
      for (const step of plan) {
        const [run] = await tx
          .insert(cycleRuns)
          .values({
            orgId,
            propertyId: property.id,
            periodStart: step.period,
            status: "running",
            startedBy: owner,
            startedRole: "owner",
            createdAt: step.now,
          })
          .returning({ id: cycleRuns.id });
        let cursor: string | null = null;
        const total = { examined: 0, invoices: 0, credits: 0, paise: 0 };
        for (;;) {
          const ids = await nextResidentIds(tx, orgId, property.id, cursor, 500);
          if (ids.length === 0) break;
          const result = await billChunk(
            tx,
            {
              property,
              periodStart: step.period,
              actor: null,
              runId: run!.id,
              jobId: null,
              now: step.now,
              jobMaxAttempts: maxAttempts,
            },
            ids,
            step.date === today ? {} : { asAt: asAt(step.date) },
          );
          total.examined += result.examined;
          total.invoices += result.invoices;
          total.credits += result.credits;
          total.paise += result.totalPaise;
          cursor = ids[ids.length - 1]!;
          if (ids.length < 500) break;
        }
        await tx
          .update(cycleRuns)
          .set({
            status: "completed",
            cursorResidentId: cursor,
            residentsExamined: total.examined,
            invoicesIssued: total.invoices,
            creditsIssued: total.credits,
            totalPaise: total.paise,
            finishedAt: step.now,
          })
          .where(eq(cycleRuns.id, run!.id));
        invoicesIssued += total.invoices;
        const cycle = await tx.execute<{ id: string }>(sql`
          select id from invoices where cycle_run_id = ${run!.id} and kind = 'cycle' order by number`);
        firstInvoices[step.period] = cycle.rows.map((r) => r.id);
      }

      // One manual adjustment below the threshold and one correction above it, both asked for by
      // the demo accountant on this period's invoices.
      const lastRun = firstInvoices[plan[2]!.period] ?? [];
      const [adjusted, waiting] = lastRun;
      const invoiceOf = async (id: string) =>
        (
          await tx.execute<{
            number: string;
            resident_id: string;
            full_name: string;
            phone: string;
            snapshot: { beds?: { room: string; bed: string }[] };
          }>(sql`
            select i.number, i.resident_id, r.full_name, r.phone_e164 as phone, i.snapshot
              from invoices i join residents r on r.id = i.resident_id and r.org_id = i.org_id
             where i.id = ${id}`)
        ).rows[0]!;
      if (adjusted) {
        const original = await invoiceOf(adjusted);
        const issued = await issueInvoice(tx, {
          property,
          residentId: original.resident_id,
          resident: { name: original.full_name, phone: original.phone },
          stayId: null,
          kind: "adjustment",
          periodStart: null,
          issueDate: today,
          dueDate: today,
          lines: [
            {
              kind: "rent",
              description: `Adjustment to ${original.number}: Rent rebate agreed with the resident`,
              amountPaise: -25_000,
              stayId: null,
              stayChargeId: null,
              periodFrom: null,
              periodTo: null,
              capped: false,
            },
          ],
          beds: original.snapshot.beds ?? [],
          lateFee: false,
          adjusts: {
            invoiceId: adjusted,
            number: original.number,
            reason: "manual",
            note: "Rent rebate agreed with the resident",
          },
          actor: null,
          ledgerType: "adjustment",
          auditAction: "invoice.adjusted",
          auditReason: "Rent rebate agreed with the resident",
        });
        await tx.insert(invoiceCorrections).values({
          orgId,
          invoiceId: adjusted,
          kind: "adjustment",
          lineKind: "rent",
          amountPaise: -25_000,
          reason: "Rent rebate agreed with the resident",
          status: "applied",
          requestedBy: accountant,
          requestedRole: "accountant",
          resultInvoiceId: issued.id,
          idempotencyKey: ADJUSTMENT_KEY,
          createdAt: now,
        });
      }
      if (waiting) {
        await tx.insert(invoiceCorrections).values({
          orgId,
          invoiceId: waiting,
          kind: "adjustment",
          lineKind: "fee",
          amountPaise: 3_000_000,
          reason: "Damage charge awaiting the owner's approval",
          status: "pending_approval",
          requestedBy: accountant,
          requestedRole: "accountant",
          idempotencyKey: PENDING_KEY,
          createdAt: now,
        });
      }
      return {
        propertyId: property.id,
        invoicesIssued,
        lateFeeInvoice: (firstInvoices[plan[1]!.period] ?? [])[0] ?? null,
      };
    },
    database,
  );
  if (!done) return { runsCreated: 0, invoicesIssued: 0 };

  // One late fee: the job of one overdue invoice of the middle period, run for real. The other
  // late-fee jobs (every invoice has one) are marked done, so the scheduler doesn't pile a fee on
  // every demo invoice the first time it runs.
  if (done.lateFeeInvoice) {
    const job = await withTenant(
      { orgId },
      async (tx) =>
        (
          await tx.execute<{ id: string }>(sql`
            select id from jobs where type = ${LATE_FEE_JOB} and payload->>'invoiceId' = ${done.lateFeeInvoice}`)
        ).rows[0],
      database,
    );
    if (job) {
      await runJobs({
        budgetMs: 15_000,
        only: [job.id],
        orgId,
        clock,
        database,
        limits: { JOB_BATCH_SECONDS: 40 },
        services: { limits: { GRACE_DAYS: limits.GRACE_DAYS, JOB_MAX_ATTEMPTS: maxAttempts } },
      });
    }
  }
  await withTenant(
    { orgId },
    (tx) =>
      tx.execute(sql`
        update jobs set status = 'succeeded', finished_at = ${now.toISOString()}, locked_until = null
         where org_id = ${orgId} and type = ${LATE_FEE_JOB} and status = 'queued'`),
    database,
  );
  return { runsCreated: 3, invoicesIssued: done.invoicesIssued };
}
