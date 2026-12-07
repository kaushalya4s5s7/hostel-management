import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { PlannedLine } from "@/lib/billing/plan";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { invoiceCorrections, invoices, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { reverseTransaction } from "../ledger";
import { reasonField } from "../inventory/common";
import { settleAfterAdjustment } from "../payments/allocate";
import { adjustedTotal, allocatedPaise } from "./balance";
import {
  PAISE_MAX,
  UUID,
  clockOf,
  idField,
  idempotencyKeyField,
  loadInvoice,
  notFound,
  uniqueViolation,
  validation,
  type BillingDeps,
  type InvoiceRecord,
} from "./common";
import { issueInvoice, loadPropertyContext } from "./engine";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";

/*
 * Corrections (spec F7.4, A6, A85): an issued invoice is never edited. A correction is a new
 * `adjustment` invoice linked to the invoice it corrects, or a void with a reversing ledger
 * transaction. Below `APPROVAL_THRESHOLD_PAISE` the requester's confirmation applies it; at or
 * above it a second `billing.adjust` holder approves. Every write locks the resident, then the
 * invoice, then (inside `issueInvoice`) the number sequence.
 */

export type RecordedCorrection = typeof invoiceCorrections.$inferSelect;

export const createAdjustmentSchema = z.strictObject({
  invoiceId: idField,
  lineKind: z.enum(["rent", "fee", "extra"], { error: "Choose rent, fee or extra." }),
  amountPaise: z
    .number({ error: "Enter the amount." })
    .int("Use whole paise.")
    .refine((value) => value !== 0, "The amount can't be 0.")
    .refine((value) => Math.abs(value) <= PAISE_MAX, "That amount is too large."),
  reason: reasonField,
  idempotencyKey: idempotencyKeyField,
});

export const voidInvoiceSchema = z.strictObject({
  invoiceId: idField,
  reason: reasonField,
  idempotencyKey: idempotencyKeyField.optional(),
});

export const approveCorrectionSchema = z.strictObject({
  correctionId: idField,
  note: z.string().trim().max(500, "Use at most 500 characters.").optional(),
});

export const rejectCorrectionSchema = z.strictObject({
  correctionId: idField,
  reason: reasonField,
});

/** What a correction came to: done, or waiting for a second approver. */
export type CorrectionOutcome =
  | {
      status: "applied";
      correctionId: string;
      /** An adjustment: the new adjustment invoice. A void: the voided invoice. */
      invoiceId: string;
      number: string;
      existing: boolean;
    }
  | { status: "pending_approval"; correctionId: string; existing: boolean };

function threshold(deps: BillingDeps): number {
  return deps.limits?.APPROVAL_THRESHOLD_PAISE ?? env().APPROVAL_THRESHOLD_PAISE;
}

/** The resident, then the invoice, locked in that order (spec "Lock order"). */
async function lockInvoice(
  tx: Transaction,
  ctx: AuthzCtx,
  invoiceId: string,
): Promise<{ invoice: InvoiceRecord; resident: typeof residents.$inferSelect }> {
  const seen = await loadInvoice(tx, ctx, "billing.adjust", invoiceId);
  const [resident] = await tx
    .select()
    .from(residents)
    .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
    .for("update");
  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, seen.id), eq(invoices.orgId, ctx.orgId)))
    .for("update");
  return { invoice: invoice!, resident: resident! };
}

function mustBeAdjustable(invoice: InvoiceRecord): void {
  if (invoice.status === "void") {
    throw new AppError("INVALID_TRANSITION", "This invoice is void and can't be adjusted.");
  }
  if (invoice.kind !== "cycle" && invoice.kind !== "adhoc") {
    throw new AppError(
      "INVALID_TRANSITION",
      "Only a rent invoice or a one-off invoice can be adjusted. Void this one instead, or adjust the invoice it belongs to.",
    );
  }
}

async function mustNotGoBelowZero(
  tx: Transaction,
  invoice: InvoiceRecord,
  amountPaise: number,
): Promise<void> {
  if ((await adjustedTotal(tx, invoice.id)) + amountPaise < 0) {
    throw new AppError(
      "ADJUSTMENT_EXCEEDS_TOTAL",
      "This adjustment would take the invoice below zero. Void the invoice instead.",
      { amountPaise: ["This would take the invoice below zero."] },
    );
  }
}

async function mustBeVoidable(tx: Transaction, invoice: InvoiceRecord): Promise<void> {
  if (invoice.status === "void") {
    throw new AppError("INVALID_TRANSITION", "This invoice is already void.");
  }
  const { rows } = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from invoices
     where adjusts_invoice_id = ${invoice.id} and org_id = ${invoice.orgId} and status <> 'void'`);
  if (Number(rows[0]!.n) > 0) {
    throw new AppError(
      "HAS_ADJUSTMENTS",
      "This invoice has adjustments. Void them first, then void the invoice.",
    );
  }
  // Payments (feature 6): an invoice with live allocations is never voided silently.
  if (((await allocatedPaise(tx, [invoice.id])).get(invoice.id) ?? 0) > 0) {
    throw new AppError("HAS_PAYMENTS", "This invoice has payments. Reverse them first.");
  }
}

async function mustNotBeWaiting(tx: Transaction, invoice: InvoiceRecord): Promise<void> {
  const { rows } = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from invoice_corrections
     where invoice_id = ${invoice.id} and org_id = ${invoice.orgId}
       and kind = 'void' and status = 'pending_approval'`);
  if (Number(rows[0]!.n) > 0) {
    throw new AppError(
      "INVALID_TRANSITION",
      "A void of this invoice is already waiting for approval.",
    );
  }
}

/** Issues the adjustment invoice of a correction (its own number, snapshot and ledger transaction). */
async function applyAdjustment(
  tx: Transaction,
  ctx: AuthzCtx,
  invoice: InvoiceRecord,
  resident: { fullName: string; phoneE164: string; id: string },
  correction: { lineKind: "rent" | "fee" | "extra"; amountPaise: number; reason: string },
  now: Date,
  audit: boolean,
) {
  const property = await loadPropertyContext(tx, ctx.orgId, invoice.propertyId);
  const today = propertyDate(now, property.timezone);
  const snapshot = invoice.snapshot as InvoiceSnapshot;
  const line: PlannedLine = {
    kind: correction.lineKind,
    description: `Adjustment to ${invoice.number}: ${correction.reason}`.slice(0, 300),
    amountPaise: correction.amountPaise,
    stayId: null,
    stayChargeId: null,
    periodFrom: null,
    periodTo: null,
    capped: false,
  };
  return issueInvoice(tx, {
    property,
    residentId: resident.id,
    resident: { name: resident.fullName, phone: resident.phoneE164 },
    stayId: null,
    kind: "adjustment",
    periodStart: null,
    issueDate: today,
    dueDate: today,
    lines: [line],
    beds: snapshot.beds ?? [],
    lateFee: false,
    adjusts: {
      invoiceId: invoice.id,
      number: invoice.number,
      reason: "manual",
      note: correction.reason,
    },
    actor: { userId: ctx.userId, role: ctx.role },
    ledgerType: "adjustment",
    auditAction: "invoice.adjusted",
    auditReason: correction.reason,
    audit,
  });
}

/** Voids the invoice and posts the exact reverse of its ledger transaction. */
async function applyVoid(
  tx: Transaction,
  ctx: AuthzCtx,
  invoice: InvoiceRecord,
  reason: string,
  now: Date,
): Promise<void> {
  await tx
    .update(invoices)
    .set({ status: "void", voidedAt: now, voidedBy: ctx.userId, voidReason: reason })
    .where(eq(invoices.id, invoice.id));
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from ledger_transactions
     where org_id = ${invoice.orgId} and source_type = 'invoice' and source_id = ${invoice.id}
       and reverses_transaction_id is null`);
  for (const original of rows) {
    await reverseTransaction(tx, invoice.orgId, original.id, {
      createdBy: ctx.userId,
      memo: `Void ${invoice.number}`,
    });
  }
  // Payments seam: a voided adjustment changes what the invoice it adjusted asks for.
  if (invoice.kind === "adjustment" && invoice.adjustsInvoiceId) {
    const [adjusted] = await tx
      .select({ propertyId: invoices.propertyId })
      .from(invoices)
      .where(eq(invoices.id, invoice.adjustsInvoiceId));
    if (adjusted) {
      await settleAfterAdjustment(
        tx,
        {
          id: invoice.adjustsInvoiceId,
          orgId: invoice.orgId,
          residentId: invoice.residentId,
          propertyId: adjusted.propertyId,
        },
        ctx.userId,
      );
    }
  }
}

function outcomeOf(
  correction: RecordedCorrection,
  invoiceNumber: string,
  existing: boolean,
): CorrectionOutcome {
  if (correction.status === "pending_approval") {
    return { status: "pending_approval", correctionId: correction.id, existing };
  }
  return {
    status: "applied",
    correctionId: correction.id,
    invoiceId: correction.resultInvoiceId ?? correction.invoiceId,
    number: invoiceNumber,
    existing,
  };
}

async function recordRequest(
  tx: Transaction,
  ctx: AuthzCtx,
  invoice: InvoiceRecord,
  correction: RecordedCorrection,
): Promise<void> {
  await recordAudit(tx, {
    orgId: ctx.orgId,
    actor: { userId: ctx.userId, role: ctx.role },
    action: "correction.requested",
    entity: { type: "invoice_correction", id: correction.id },
    propertyId: invoice.propertyId,
    reason: correction.reason,
    after: {
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      kind: correction.kind,
      lineKind: correction.lineKind,
      amountPaise: correction.amountPaise,
    },
  });
}

async function existingCorrection(
  tx: Transaction,
  ctx: AuthzCtx,
  key: string,
): Promise<RecordedCorrection | undefined> {
  const [row] = await tx
    .select()
    .from(invoiceCorrections)
    .where(
      and(eq(invoiceCorrections.orgId, ctx.orgId), eq(invoiceCorrections.idempotencyKey, key)),
    );
  return row;
}

async function numberOf(tx: Transaction, invoiceId: string): Promise<string> {
  const { rows } = await tx.execute<{ number: string }>(
    sql`select number from invoices where id = ${invoiceId}`,
  );
  return rows[0]!.number;
}

/**
 * `createAdjustment` (`billing.adjust`, AC16): a correction of an issued rent or one-off invoice
 * by a line of kind rent, fee or extra, in either direction. The adjusted total (the invoice plus
 * its live adjustments plus this) must stay at or above 0 (`ADJUSTMENT_EXCEEDS_TOTAL`); a void or
 * non-adjustable invoice is `INVALID_TRANSITION`. Below the approval threshold it is issued at
 * once as an `adjustment` invoice linked to the original (audited `invoice.adjusted`); at or above
 * it, it waits for a second approver (`correction.requested`). The original never changes. A retry
 * with the same key returns the first result.
 */
export async function createAdjustment(
  ctx: AuthzCtx,
  rawInput: z.input<typeof createAdjustmentSchema>,
  deps: BillingDeps = {},
): Promise<CorrectionOutcome> {
  const input = createAdjustmentSchema.parse(rawInput);
  const now = clockOf(deps).now();
  const limit = threshold(deps);
  const database = deps.database ?? db();
  try {
    return await withTenant(
      ctx,
      async (tx): Promise<CorrectionOutcome> => {
        const { invoice, resident } = await lockInvoice(tx, ctx, input.invoiceId);
        const first = await existingCorrection(tx, ctx, input.idempotencyKey);
        if (first) {
          if (first.invoiceId !== invoice.id || first.kind !== "adjustment") {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return outcomeOf(
            first,
            await numberOf(tx, first.resultInvoiceId ?? first.invoiceId),
            true,
          );
        }
        mustBeAdjustable(invoice);
        await mustNotGoBelowZero(tx, invoice, input.amountPaise);

        const pending = Math.abs(input.amountPaise) >= limit;
        if (pending) {
          const [row] = await tx
            .insert(invoiceCorrections)
            .values({
              orgId: ctx.orgId,
              invoiceId: invoice.id,
              kind: "adjustment",
              lineKind: input.lineKind,
              amountPaise: input.amountPaise,
              reason: input.reason,
              status: "pending_approval",
              requestedBy: ctx.userId,
              requestedRole: ctx.role,
              idempotencyKey: input.idempotencyKey,
            })
            .returning();
          await recordRequest(tx, ctx, invoice, row!);
          return outcomeOf(row!, invoice.number, false);
        }
        const issued = await applyAdjustment(tx, ctx, invoice, resident, input, now, true);
        const [row] = await tx
          .insert(invoiceCorrections)
          .values({
            orgId: ctx.orgId,
            invoiceId: invoice.id,
            kind: "adjustment",
            lineKind: input.lineKind,
            amountPaise: input.amountPaise,
            reason: input.reason,
            status: "applied",
            requestedBy: ctx.userId,
            requestedRole: ctx.role,
            resultInvoiceId: issued.id,
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        return outcomeOf(row!, issued.number, false);
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "invoice_corrections_org_idempotency_key") {
      return retried(ctx, input.idempotencyKey, input.invoiceId, "adjustment", database);
    }
    throw error;
  }
}

/** A concurrent retry with the same key won the insert: its result. */
async function retried(
  ctx: AuthzCtx,
  key: string,
  invoiceId: string,
  kind: "adjustment" | "void",
  database: ReturnType<typeof db>,
): Promise<CorrectionOutcome> {
  return withTenant(
    ctx,
    async (tx) => {
      const first = await existingCorrection(tx, ctx, key);
      if (!first || first.invoiceId !== invoiceId || first.kind !== kind) {
        throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
      }
      return outcomeOf(first, await numberOf(tx, first.resultInvoiceId ?? first.invoiceId), true);
    },
    database,
  );
}

/**
 * `voidInvoice` (`billing.adjust`, AC17): voids an issued invoice of any kind with a reason. An
 * invoice with live adjustments is `HAS_ADJUSTMENTS` (void those first), with payments
 * `HAS_PAYMENTS`, already void `INVALID_TRANSITION`. Voiding sets the status with who, when and
 * why, posts the reverse of the invoice's ledger transaction (at most once) and frees the cycle
 * key, so the next pass of the run issues a new invoice. At or above the approval threshold (by
 * the invoice's total) it waits for a second approver. Audited `invoice.voided`.
 */
export async function voidInvoice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof voidInvoiceSchema>,
  deps: BillingDeps = {},
): Promise<CorrectionOutcome> {
  const input = voidInvoiceSchema.parse(rawInput);
  const key = input.idempotencyKey ?? randomUUID();
  const now = clockOf(deps).now();
  const limit = threshold(deps);
  const database = deps.database ?? db();
  try {
    return await withTenant(
      ctx,
      async (tx): Promise<CorrectionOutcome> => {
        const { invoice } = await lockInvoice(tx, ctx, input.invoiceId);
        const first = await existingCorrection(tx, ctx, key);
        if (first) {
          if (first.invoiceId !== invoice.id || first.kind !== "void") {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return outcomeOf(first, invoice.number, true);
        }
        await mustBeVoidable(tx, invoice);
        await mustNotBeWaiting(tx, invoice);

        const pending = Math.abs(invoice.totalPaise) >= limit;
        const [row] = await tx
          .insert(invoiceCorrections)
          .values({
            orgId: ctx.orgId,
            invoiceId: invoice.id,
            kind: "void",
            amountPaise: invoice.totalPaise,
            reason: input.reason,
            status: pending ? "pending_approval" : "applied",
            requestedBy: ctx.userId,
            requestedRole: ctx.role,
            idempotencyKey: key,
          })
          .returning();
        if (pending) {
          await recordRequest(tx, ctx, invoice, row!);
          return outcomeOf(row!, invoice.number, false);
        }
        await applyVoid(tx, ctx, invoice, input.reason, now);
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "invoice.voided",
          entity: { type: "invoice", id: invoice.id },
          propertyId: invoice.propertyId,
          reason: input.reason,
          before: { status: invoice.status, number: invoice.number },
          after: { status: "void", correctionId: row!.id },
        });
        return outcomeOf(row!, invoice.number, false);
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "invoice_corrections_org_idempotency_key") {
      return retried(ctx, key, input.invoiceId, "void", database);
    }
    throw error;
  }
}

/** A pending correction, found by id inside the caller's scope (`NOT_FOUND` outside it). */
async function loadPending(
  tx: Transaction,
  ctx: AuthzCtx,
  correctionId: string,
): Promise<{
  correction: RecordedCorrection;
  invoice: InvoiceRecord;
  resident: typeof residents.$inferSelect;
}> {
  if (!UUID.test(correctionId)) throw notFound();
  const [seen] = await tx
    .select()
    .from(invoiceCorrections)
    .where(and(eq(invoiceCorrections.id, correctionId), eq(invoiceCorrections.orgId, ctx.orgId)));
  if (!seen) throw notFound();
  // The invoice's property decides who may see it; then the locks, in order.
  const { invoice, resident } = await lockInvoice(tx, ctx, seen.invoiceId);
  const [correction] = await tx
    .select()
    .from(invoiceCorrections)
    .where(eq(invoiceCorrections.id, seen.id))
    .for("update");
  if (!correction || correction.status !== "pending_approval") {
    throw new AppError("INVALID_TRANSITION", "This correction has already been decided.");
  }
  return { correction, invoice, resident };
}

/**
 * `approveCorrection` (`billing.adjust`, AC16, AC17): a second `billing.adjust` holder applies a
 * pending correction. The requester can't approve their own (`SELF_APPROVAL_NOT_ALLOWED`, 403);
 * one that is no longer pending is `INVALID_TRANSITION`. Every rule is checked again under lock
 * (an invoice voided or adjusted meanwhile fails the approval) before the adjustment is issued or
 * the invoice voided. Audited `correction.approved`, with the result.
 */
export async function approveCorrection(
  ctx: AuthzCtx,
  rawInput: z.input<typeof approveCorrectionSchema>,
  deps: BillingDeps = {},
): Promise<CorrectionOutcome> {
  const input = approveCorrectionSchema.parse(rawInput);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx): Promise<CorrectionOutcome> => {
      const { correction, invoice, resident } = await loadPending(tx, ctx, input.correctionId);
      if (correction.requestedBy === ctx.userId) {
        throw new AppError(
          "SELF_APPROVAL_NOT_ALLOWED",
          "Someone else with the right to adjust invoices has to approve this.",
        );
      }
      let resultInvoiceId: string | null = null;
      let resultNumber = invoice.number;
      if (correction.kind === "adjustment") {
        mustBeAdjustable(invoice);
        await mustNotGoBelowZero(tx, invoice, correction.amountPaise);
        const issued = await applyAdjustment(
          tx,
          ctx,
          invoice,
          resident,
          {
            lineKind: correction.lineKind!,
            amountPaise: correction.amountPaise,
            reason: correction.reason,
          },
          now,
          false,
        );
        resultInvoiceId = issued.id;
        resultNumber = issued.number;
      } else {
        await mustBeVoidable(tx, invoice);
        await applyVoid(tx, ctx, invoice, correction.reason, now);
      }
      const [decided] = await tx
        .update(invoiceCorrections)
        .set({
          status: "applied",
          decidedBy: ctx.userId,
          decidedAt: now,
          decisionNote: input.note ?? null,
          resultInvoiceId,
        })
        .where(eq(invoiceCorrections.id, correction.id))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "correction.approved",
        entity: { type: "invoice_correction", id: correction.id },
        propertyId: invoice.propertyId,
        reason: input.note ?? null,
        before: { status: "pending_approval" },
        after: {
          status: "applied",
          kind: correction.kind,
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
          resultInvoiceId,
          resultNumber,
          amountPaise: correction.amountPaise,
        },
      });
      return outcomeOf(decided!, resultNumber, false);
    },
    deps.database ?? db(),
  );
}

/**
 * `rejectCorrection` (`billing.adjust`): declines a pending correction with a reason; nothing is
 * issued. One that is no longer pending is `INVALID_TRANSITION`. Audited `correction.rejected`.
 */
export async function rejectCorrection(
  ctx: AuthzCtx,
  rawInput: z.input<typeof rejectCorrectionSchema>,
  deps: BillingDeps = {},
): Promise<{ correctionId: string; status: "rejected" }> {
  const input = rejectCorrectionSchema.parse(rawInput);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const { correction, invoice } = await loadPending(tx, ctx, input.correctionId);
      await tx
        .update(invoiceCorrections)
        .set({
          status: "rejected",
          decidedBy: ctx.userId,
          decidedAt: now,
          decisionNote: input.reason,
        })
        .where(eq(invoiceCorrections.id, correction.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "correction.rejected",
        entity: { type: "invoice_correction", id: correction.id },
        propertyId: invoice.propertyId,
        reason: input.reason,
        before: { status: "pending_approval" },
        after: {
          status: "rejected",
          kind: correction.kind,
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
        },
      });
      return { correctionId: correction.id, status: "rejected" as const };
    },
    deps.database ?? db(),
  );
}
