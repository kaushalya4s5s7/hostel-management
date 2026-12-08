import "server-only";
import { sql } from "drizzle-orm";
import { addDays, maxDate } from "@/lib/billing/dates";
import {
  capDiscounts,
  planStay,
  sumLines,
  type ChargeInput,
  type PlannedLine,
} from "@/lib/billing/plan";
import type { Cycle } from "@/lib/billing/periods";
import { maskPhone, periodOf, type InvoiceSnapshot } from "@/lib/billing/snapshot";
import { propertyDate, startOfDay } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import { inList } from "../db/in-list";
import { invoiceLines, invoices } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { enqueue } from "../jobs/queue";
import { invoicePosting, postTransaction } from "../ledger";
import type { Actor } from "./common";
import { loadCoverage } from "./coverage";
import { loadCreditSources, planCredits } from "./credit-plan";
import { applyCredit, residentsWithCredit, settleAfterAdjustment } from "../payments/allocate";
import { nextInvoiceNumber } from "./numbers";
import type { ChunkData, PlannedCredit, PropertyContext, ResidentPlan, StayRow } from "./types";

export type { ChunkData, PropertyContext, ResidentPlan } from "./types";

/** The job that adds a late fee to an overdue cycle invoice (billing-05). */
export const LATE_FEE_JOB = "billing.late_fee";

/*
 * The billing engine (spec "Cycle run"): from a chunk of residents to their invoices. One pure
 * computation (`planChunk`, over loaded rows) serves the run and the preview, so what the
 * operator confirms is what the run issues. The database layer around it locks the residents
 * first (lock order: run, resident, invoices, sequence), reads everything the plan needs in a
 * few grouped queries, and writes each invoice with its lines, ledger transaction and audit row.
 */

export async function loadPropertyContext(
  tx: Transaction,
  orgId: string,
  propertyId: string,
): Promise<PropertyContext> {
  const { rows } = await tx.execute<{
    id: string;
    org_name: string;
    name: string;
    address: string;
    timezone: string;
    billing_day: number;
    grace_days: number;
    late_fee_paise: string;
    cycle_start_month: number | null;
    status: "active" | "archived";
  }>(sql`
    select p.id, o.name as org_name, p.name, p.address, p.timezone, p.billing_day, p.grace_days,
           p.late_fee_paise::text, s.cycle_start_month, p.status
      from properties p
      join organizations o on o.id = p.org_id
      left join billing_settings s on s.property_id = p.id and s.org_id = p.org_id
     where p.id = ${propertyId} and p.org_id = ${orgId}`);
  const row = rows[0];
  if (!row) throw new Error("loadPropertyContext: no such property");
  return {
    id: row.id,
    orgId,
    orgName: row.org_name,
    name: row.name,
    address: row.address,
    timezone: row.timezone,
    billingDay: row.billing_day,
    graceDays: row.grace_days,
    lateFeePaise: Number(row.late_fee_paise),
    cycleStartMonth: row.cycle_start_month ?? 1,
    status: row.status,
  };
}

/** The residents with a checked-in stay in the property after the cursor, in id order. */
export async function nextResidentIds(
  tx: Transaction,
  orgId: string,
  propertyId: string,
  after: string | null,
  limit: number,
): Promise<string[]> {
  const { rows } = await tx.execute<{ resident_id: string }>(sql`
    select distinct resident_id from stays
     where org_id = ${orgId} and property_id = ${propertyId}
       and kind = 'stay' and status in ('active', 'ended') and billing_start is not null
       ${after ? sql`and resident_id > ${after}` : sql``}
     order by resident_id
     limit ${limit}`);
  return rows.map((row) => row.resident_id);
}

/** Locks the residents of a chunk, in id order, first of everything (spec "Lock order"). */
export async function lockResidents(
  tx: Transaction,
  orgId: string,
  residentIds: readonly string[],
): Promise<void> {
  if (residentIds.length === 0) return;
  await tx.execute(sql`
    select id from residents
     where org_id = ${orgId} and ${inList(sql`id::text`, residentIds)}
     order by id for update`);
}

/**
 * The recurring charges of each stay's chain (spec F7.2): the stay's own and those of the stays
 * it continues by transfer (`previous_stay_id`), in the order they were made (the order the
 * discount cap cuts in). One recursive query for the whole chunk.
 */
async function loadCharges(
  tx: Transaction,
  orgId: string,
  stayIds: readonly string[],
): Promise<Map<string, ChargeInput[]>> {
  const charges = new Map<string, ChargeInput[]>();
  if (stayIds.length === 0) return charges;
  const { rows } = await tx.execute<{
    stay_id: string;
    id: string;
    kind: ChargeInput["kind"];
    description: string;
    monthly_paise: string;
    effective_from: string;
    effective_to: string | null;
  }>(sql`
    with recursive chain(stay_id, ancestor_id, previous_id) as (
      select id, id, previous_stay_id from stays
       where org_id = ${orgId} and ${inList(sql`id::text`, stayIds)}
      union all
      select c.stay_id, s.id, s.previous_stay_id
        from chain c join stays s on s.id = c.previous_id and s.org_id = ${orgId}
    )
    select c.stay_id, sc.id, sc.kind, sc.description, sc.monthly_paise::text,
           sc.effective_from::text, sc.effective_to::text
      from chain c
      join stay_charges sc on sc.stay_id = c.ancestor_id and sc.org_id = ${orgId}
     order by c.stay_id, sc.created_at, sc.id`);
  for (const row of rows) {
    const list = charges.get(row.stay_id) ?? [];
    list.push({
      id: row.id,
      kind: row.kind,
      description: row.description,
      monthlyPaise: Number(row.monthly_paise),
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
    });
    charges.set(row.stay_id, list);
  }
  return charges;
}

/** Everything a chunk's plan needs, in a handful of grouped queries (never one per stay). */
export async function loadChunk(
  tx: Transaction,
  property: PropertyContext,
  periodStart: string,
  residentIds: readonly string[],
): Promise<ChunkData> {
  const orgId = property.orgId;
  const residents = new Map<string, { name: string; phone: string }>();
  const stays = new Map<string, StayRow[]>();
  if (residentIds.length === 0) {
    return {
      residents,
      stays,
      invoiced: new Set(),
      deposited: new Set(),
      charges: new Map(),
      credits: { lines: [], invoices: new Map() },
    };
  }

  const people = await tx.execute<{ id: string; full_name: string; phone_e164: string }>(sql`
    select id, full_name, phone_e164 from residents
     where org_id = ${orgId} and ${inList(sql`id::text`, residentIds)}`);
  for (const row of people.rows) {
    residents.set(row.id, { name: row.full_name, phone: row.phone_e164 });
  }

  const stayRows = await tx.execute<{
    id: string;
    resident_id: string;
    previous_stay_id: string | null;
    monthly_rate_paise: string;
    deposit_paise: string;
    billing_cycle: Cycle;
    billing_start: string;
    period_end: string | null;
    room: string;
    bed: string;
  }>(sql`
    select s.id, s.resident_id, s.previous_stay_id, s.monthly_rate_paise::text,
           s.deposit_paise::text, s.billing_cycle, s.billing_start::text,
           upper(s.period)::text as period_end, r.number as room, b.code as bed
      from stays s
      join beds b on b.id = s.bed_id
      join rooms r on r.id = b.room_id
     where s.org_id = ${orgId} and s.property_id = ${property.id}
       and s.kind = 'stay' and s.status in ('active', 'ended') and s.billing_start is not null
       and ${inList(sql`s.resident_id::text`, residentIds)}
     order by s.resident_id, s.billing_start, s.id`);
  const stayIds = stayRows.rows.map((row) => row.id);
  const coverage = await loadCoverage(tx, orgId, stayIds);
  for (const row of stayRows.rows) {
    const list = stays.get(row.resident_id) ?? [];
    list.push({
      id: row.id,
      residentId: row.resident_id,
      previousStayId: row.previous_stay_id,
      cycle: row.billing_cycle,
      monthlyRatePaise: Number(row.monthly_rate_paise),
      depositPaise: Number(row.deposit_paise),
      billingStart: row.billing_start,
      end: row.period_end,
      coverage: coverage.get(row.id) ?? null,
      room: row.room,
      bed: row.bed,
    });
    stays.set(row.resident_id, list);
  }

  const existing = await tx.execute<{ resident_id: string }>(sql`
    select resident_id from invoices
     where org_id = ${orgId} and property_id = ${property.id} and kind = 'cycle'
       and period_start = ${periodStart} and status <> 'void'
       and ${inList(sql`resident_id::text`, residentIds)}`);
  const deposits =
    stayIds.length === 0
      ? { rows: [] as { stay_id: string }[] }
      : await tx.execute<{ stay_id: string }>(sql`
          select stay_id from invoices
           where org_id = ${orgId} and kind = 'deposit' and status <> 'void'
             and ${inList(sql`stay_id::text`, stayIds)}`);

  return {
    residents,
    stays,
    invoiced: new Set(existing.rows.map((row) => row.resident_id)),
    deposited: new Set(deposits.rows.map((row) => row.stay_id)),
    charges: await loadCharges(tx, orgId, stayIds),
    credits: await loadCreditSources(tx, orgId, [...stays.values()].flat()),
  };
}

export function planChunk(
  data: ChunkData,
  property: PropertyContext,
  periodStart: string,
  residentIds: readonly string[],
): ResidentPlan[] {
  const rules = { billingDay: property.billingDay, cycleStartMonth: property.cycleStartMonth };
  return residentIds.map((residentId) => {
    const person = data.residents.get(residentId);
    const base: ResidentPlan = {
      residentId,
      name: person?.name ?? "",
      skipped: data.invoiced.has(residentId),
      lines: [],
      totalPaise: 0,
      beds: [],
      deposits: [],
      // Credits are owed whether or not the period's invoice exists already.
      credits: planCredits(data, residentId),
    };
    if (base.skipped) return base;
    const lines: PlannedLine[] = [];
    for (const stay of data.stays.get(residentId) ?? []) {
      const plan = planStay(stay, data.charges.get(stay.id) ?? [], periodStart, rules);
      if (plan.range === null) continue;
      lines.push(...plan.lines);
      if (
        plan.lines.length > 0 &&
        !base.beds.some((b) => b.room === stay.room && b.bed === stay.bed)
      ) {
        base.beds.push({ room: stay.room, bed: stay.bed });
      }
      if (stay.previousStayId === null && stay.depositPaise > 0 && !data.deposited.has(stay.id)) {
        base.deposits.push({
          stayId: stay.id,
          amountPaise: stay.depositPaise,
          room: stay.room,
          bed: stay.bed,
        });
      }
    }
    base.lines = capDiscounts(lines);
    base.totalPaise = sumLines(base.lines);
    // A deposit is invoiced only with a cycle invoice: with nothing to bill, nothing is issued.
    if (base.lines.length === 0) base.deposits = [];
    return base;
  });
}

/** What the invoice writer needs. */
export interface NewInvoice {
  property: PropertyContext;
  residentId: string;
  resident: { name: string; phone: string };
  stayId: string | null;
  kind: "cycle" | "adhoc" | "deposit" | "adjustment" | "opening_balance";
  periodStart: string | null;
  issueDate: string;
  dueDate: string;
  lines: readonly PlannedLine[];
  beds: { room: string; bed: string }[];
  /** Snapshot the property's late-fee policy (cycle invoices only). */
  lateFee: boolean;
  adjusts?: InvoiceSnapshot["adjusts"];
  cycleRunId?: string | null;
  actor: Actor;
  /** Correlation id of the audit row: a job id, or the request's when null. */
  requestId?: string | null;
  idempotencyKey?: string | null;
  ledgerType: "charge" | "deposit" | "adjustment" | "opening_balance";
  /** The ledger transaction's memo (default: the invoice number); opening balances carry their provenance. */
  memo?: string;
  /** For an opening balance: where the figure comes from (stored in the snapshot). */
  provenance?: InvoiceSnapshot["provenance"];
  /** Merged into the audit row's `after` (an import batch id). */
  auditExtra?: Record<string, unknown>;
  auditAction:
    "invoice.issued" | "invoice.adjusted" | "invoice.credited" | "invoice.late_fee_added";
  auditReason?: string | null;
  /** Write the invoice's own audit row (default). An approval writes its own row instead. */
  audit?: boolean;
  /** `max_attempts` of the late-fee job a cycle invoice enqueues. */
  jobMaxAttempts?: number;
  /** A cycle run applies advance credit once per chunk itself (A110). */
  skipCredit?: boolean;
}

export interface IssuedInvoice {
  id: string;
  number: string;
  totalPaise: number;
  dueDate: string;
  lateFeeFrom: string | null;
  lateFeePaise: number;
}

/**
 * Writes one invoice in the caller's transaction: its number (the sequence is locked last), the
 * invoice with its snapshot, its lines, one balanced ledger transaction and one audit row. The
 * database then holds the invariants: the cycle key, the lines-sum and the zero-sum triggers.
 */
export async function issueInvoice(tx: Transaction, input: NewInvoice): Promise<IssuedInvoice> {
  const { property } = input;
  const total = sumLines(input.lines);
  const number = await nextInvoiceNumber(tx, property.orgId);
  const lateFee =
    input.lateFee && property.lateFeePaise > 0
      ? {
          amountPaise: property.lateFeePaise,
          graceDays: property.graceDays,
          appliesFrom: addDays(input.dueDate, property.graceDays + 1),
        }
      : null;
  const snapshot: InvoiceSnapshot = {
    version: 1,
    number,
    kind: input.kind,
    organization: { name: property.orgName },
    property: { name: property.name, address: property.address },
    resident: { name: input.resident.name, phoneMasked: maskPhone(input.resident.phone) },
    beds: input.beds,
    period: periodOf(input.lines),
    issueDate: input.issueDate,
    dueDate: input.dueDate,
    lines: input.lines.map((line) => ({
      kind: line.kind,
      description: line.description,
      amountPaise: line.amountPaise,
      periodFrom: line.periodFrom,
      periodTo: line.periodTo,
      capped: line.capped,
    })),
    totalPaise: total,
    lateFee,
    adjusts: input.adjusts ?? null,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  };
  const [row] = await tx
    .insert(invoices)
    .values({
      orgId: property.orgId,
      propertyId: property.id,
      residentId: input.residentId,
      stayId: input.stayId,
      number,
      kind: input.kind,
      periodStart: input.periodStart,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      totalPaise: total,
      snapshot,
      lateFeePaise: lateFee?.amountPaise ?? 0,
      lateFeeFrom: lateFee?.appliesFrom ?? null,
      adjustsInvoiceId: input.adjusts?.invoiceId ?? null,
      adjustmentReason: input.adjusts?.reason ?? null,
      cycleRunId: input.cycleRunId ?? null,
      createdBy: input.actor?.userId ?? null,
      createdRole: input.actor?.role ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
    })
    .returning({ id: invoices.id });
  if (input.lines.length > 0) {
    await tx.insert(invoiceLines).values(
      input.lines.map((line, position) => ({
        orgId: property.orgId,
        invoiceId: row!.id,
        kind: line.kind,
        description: line.description,
        amountPaise: line.amountPaise,
        stayId: line.stayId,
        stayChargeId: line.stayChargeId,
        periodFrom: line.periodFrom,
        periodTo: line.periodTo,
        capped: line.capped,
        position,
      })),
    );
  }
  await postTransaction(tx, {
    orgId: property.orgId,
    residentId: input.residentId,
    type: input.ledgerType,
    source: { type: "invoice", id: row!.id },
    memo: input.memo ?? number,
    createdBy: input.actor?.userId ?? null,
    entries: invoicePosting(input.lines),
  });
  if (input.audit !== false) {
    await recordAudit(tx, {
      orgId: property.orgId,
      actor: input.actor,
      action: input.auditAction,
      entity: { type: "invoice", id: row!.id },
      propertyId: property.id,
      reason: input.auditReason ?? null,
      after: {
        number,
        kind: input.kind,
        residentId: input.residentId,
        periodStart: input.periodStart,
        totalPaise: total,
        cycleRunId: input.cycleRunId ?? null,
        adjustsInvoiceId: input.adjusts?.invoiceId ?? null,
        ...input.auditExtra,
      },
      requestId: input.requestId ?? undefined,
    });
  }
  // A cycle invoice with a late-fee policy gets its late-fee job, in this transaction (the
  // outbox): due at the start of the day the fee applies from, in the property's time zone.
  if (input.kind === "cycle" && lateFee) {
    await enqueue(tx, {
      orgId: property.orgId,
      type: LATE_FEE_JOB,
      payload: { invoiceId: row!.id },
      dedupKey: `late_fee:${row!.id}`,
      runAfter: startOfDay(lateFee.appliesFrom, property.timezone),
      maxAttempts: input.jobMaxAttempts,
    });
  }
  // Payments seams (feature 6): an adjustment changes what the invoice it adjusts asks for
  // (A111), and a new payable invoice takes the resident's advance credit in this property (A110).
  if (input.kind === "adjustment" && input.adjusts) {
    await settleAfterAdjustment(
      tx,
      {
        id: input.adjusts.invoiceId,
        orgId: property.orgId,
        residentId: input.residentId,
        propertyId: property.id,
      },
      input.actor?.userId ?? null,
    );
  } else if (input.kind !== "adjustment" && !input.skipCredit) {
    await applyCredit(tx, property.orgId, input.residentId, property.id);
  }
  return {
    id: row!.id,
    number,
    totalPaise: total,
    dueDate: input.dueDate,
    lateFeeFrom: lateFee?.appliesFrom ?? null,
    lateFeePaise: lateFee?.amountPaise ?? 0,
  };
}

export interface BillTarget {
  property: PropertyContext;
  periodStart: string;
  actor: Actor;
  /** The run's id and the job's id (audit correlation). */
  runId: string | null;
  jobId: string | null;
  now: Date;
  /** `max_attempts` of the jobs this writes (the late-fee job); the env default when absent. */
  jobMaxAttempts?: number;
}

export interface ChunkResult {
  examined: number;
  invoices: number;
  credits: number;
  totalPaise: number;
}

/**
 * Bills a chunk of residents in the caller's transaction. Locks them first, in id order, then
 * reads their stays, coverage and existing invoices and issues what is missing: a resident who
 * already holds a live cycle invoice for the period is skipped, a resident with nothing to bill
 * gets none. The cycle invoice comes first, then the deposit invoices of stays billed for the
 * first time. The caller holds the run's row lock (if there is a run).
 */
export async function billChunk(
  tx: Transaction,
  target: BillTarget,
  residentIds: readonly string[],
  options: { asAt?: (data: ChunkData) => void; withoutDeposits?: boolean } = {},
): Promise<ChunkResult> {
  const { property, periodStart } = target;
  await lockResidents(tx, property.orgId, residentIds);
  const data = await loadChunk(tx, property, periodStart, residentIds);
  // The demo bills periods in the past "as they stood then" (see billing/demo.ts).
  options.asAt?.(data);
  const plans = planChunk(data, property, periodStart, residentIds);
  // Final billing of an ended stay: a deposit is taken to be held during a stay, so one that
  // was never invoiced is not invoiced on the way out (review-round-1 AC17).
  if (options.withoutDeposits) for (const plan of plans) plan.deposits = [];
  const issueDate = propertyDate(target.now, property.timezone);
  const dueDate = maxDate(periodStart, issueDate);
  const result: ChunkResult = {
    examined: residentIds.length,
    invoices: 0,
    credits: 0,
    totalPaise: 0,
  };

  for (const plan of plans) {
    const resident = data.residents.get(plan.residentId)!;
    for (const credit of plan.credits) {
      await issueCredit(tx, target, resident, plan.residentId, credit, issueDate);
      result.credits += 1;
      result.totalPaise += credit.totalPaise;
    }
    if (plan.skipped || plan.lines.length === 0) continue;
    const common = {
      property,
      residentId: plan.residentId,
      resident,
      issueDate,
      dueDate,
      cycleRunId: target.runId,
      actor: target.actor,
      requestId: target.jobId,
    };
    const cycle = await issueInvoice(tx, {
      ...common,
      stayId: null,
      kind: "cycle",
      periodStart,
      lines: plan.lines,
      beds: plan.beds,
      lateFee: true,
      ledgerType: "charge",
      auditAction: "invoice.issued",
      jobMaxAttempts: target.jobMaxAttempts,
      skipCredit: true,
    });
    result.invoices += 1;
    result.totalPaise += cycle.totalPaise;
    for (const deposit of plan.deposits) {
      const issued = await issueInvoice(tx, {
        ...common,
        stayId: deposit.stayId,
        kind: "deposit",
        periodStart: null,
        lines: [
          {
            kind: "deposit",
            description: "Security deposit (refundable)",
            amountPaise: deposit.amountPaise,
            stayId: deposit.stayId,
            stayChargeId: null,
            periodFrom: null,
            periodTo: null,
            capped: false,
          },
        ],
        beds: [{ room: deposit.room, bed: deposit.bed }],
        lateFee: false,
        ledgerType: "deposit",
        auditAction: "invoice.issued",
        skipCredit: true,
      });
      result.invoices += 1;
      result.totalPaise += issued.totalPaise;
    }
  }
  // Advance credit (A110): one grouped query for the chunk, then only the residents who hold some.
  for (const residentId of await residentsWithCredit(
    tx,
    property.orgId,
    property.id,
    residentIds,
  )) {
    await applyCredit(tx, property.orgId, residentId, property.id);
  }
  return result;
}

/**
 * Issues one credit adjustment (`stay_credit`) against the invoice that billed days after a stay
 * ended: a system adjustment with no approval, one line per credited line, its own number and
 * ledger transaction, audited `invoice.credited`.
 */
export async function issueCredit(
  tx: Transaction,
  target: BillTarget,
  resident: { name: string; phone: string },
  residentId: string,
  credit: PlannedCredit,
  issueDate: string,
): Promise<IssuedInvoice> {
  return issueInvoice(tx, {
    property: target.property,
    residentId,
    resident,
    stayId: null,
    kind: "adjustment",
    periodStart: null,
    issueDate,
    dueDate: issueDate,
    lines: credit.lines.map((line) => ({
      kind: line.kind as PlannedLine["kind"],
      description: `Credit: ${line.description}`.slice(0, 300),
      amountPaise: line.amountPaise,
      stayId: line.stayId,
      stayChargeId: line.stayChargeId,
      periodFrom: line.periodFrom,
      periodTo: line.periodTo,
      capped: false,
    })),
    beds: [{ room: credit.room, bed: credit.bed }],
    lateFee: false,
    adjusts: {
      invoiceId: credit.invoice.id,
      number: credit.invoice.number,
      reason: "stay_credit",
      note: null,
    },
    actor: target.actor,
    requestId: target.jobId,
    ledgerType: "adjustment",
    auditAction: "invoice.credited",
  });
}
