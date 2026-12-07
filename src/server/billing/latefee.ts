import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { PlannedLine } from "@/lib/billing/plan";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { propertyDate } from "@/lib/dates";
import { invoices, residents, subscriptions } from "../db/schema";
import { env } from "../env";
import type { JobHandler } from "../jobs/registry";
import { effectiveStatus } from "../subscriptions/status";
import { amountDue } from "./balance";
import { issueInvoice, loadPropertyContext } from "./engine";

const DAY_MS = 86_400_000;

/**
 * The job `billing.late_fee` (spec "Late fee", AC19, A86): enqueued with a cycle invoice, due at
 * the start of the day after the grace days. It issues one `late_fee` adjustment of the amount
 * snapshotted on the invoice, a system action (audited `invoice.late_fee_added` with the job's id
 * as correlation id), unless the invoice is void, already has a late fee, or has nothing left to
 * pay (an amount due of 0 or less: fully credited). A read-only organisation defers the job by a
 * day; a closed one drops it. The database allows one live late fee per invoice, so it is once
 * per invoice however often the job runs.
 */
export const handleLateFee: JobHandler = async (tx, job, context) => {
  const invoiceId = String(job.payload.invoiceId ?? "");
  const [seen] = await tx
    .select({ residentId: invoices.residentId })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, job.orgId)));
  if (!seen) return { done: true };

  // Lock order: the resident, then the invoice, then the sequence (inside issueInvoice).
  const [resident] = await tx
    .select()
    .from(residents)
    .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, job.orgId)))
    .for("update");
  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, job.orgId)))
    .for("update");
  if (!invoice || !resident) return { done: true };
  if (invoice.status === "void" || invoice.lateFeePaise <= 0) return { done: true };

  const now = context.clock.now();
  const [subscription] = await tx
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
    })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, job.orgId));
  if (subscription) {
    const graceDays = context.services.limits?.GRACE_DAYS ?? env().GRACE_DAYS;
    const status = effectiveStatus(subscription, now, graceDays).status;
    // A closed organisation is gone: no fee. A read-only one can't be charged yet: try tomorrow.
    if (status === "closed") return { done: true };
    if (status === "read_only") return { done: false, runAfter: new Date(now.getTime() + DAY_MS) };
  }

  const { rows: existing } = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from invoices
     where adjusts_invoice_id = ${invoice.id} and org_id = ${job.orgId}
       and adjustment_reason = 'late_fee' and status <> 'void'`);
  if (Number(existing[0]!.n) > 0) return { done: true };
  if (((await amountDue(tx, [invoice.id])).get(invoice.id) ?? 0) <= 0) return { done: true };

  const property = await loadPropertyContext(tx, job.orgId, invoice.propertyId);
  const today = propertyDate(now, property.timezone);
  const line: PlannedLine = {
    kind: "late_fee",
    description: `Late fee for ${invoice.number}`,
    amountPaise: invoice.lateFeePaise,
    stayId: null,
    stayChargeId: null,
    periodFrom: null,
    periodTo: null,
    capped: false,
  };
  await issueInvoice(tx, {
    property,
    residentId: resident.id,
    resident: { name: resident.fullName, phone: resident.phoneE164 },
    stayId: null,
    kind: "adjustment",
    periodStart: null,
    issueDate: today,
    dueDate: today,
    lines: [line],
    beds: (invoice.snapshot as InvoiceSnapshot).beds ?? [],
    lateFee: false,
    adjusts: { invoiceId: invoice.id, number: invoice.number, reason: "late_fee", note: null },
    actor: null,
    requestId: job.id,
    ledgerType: "adjustment",
    auditAction: "invoice.late_fee_added",
  });
  return { done: true };
};
