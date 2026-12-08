import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { settlementFigures } from "@/lib/settlement";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { notify } from "../communications";
import { db } from "../db/client";
import { residents, settlementDeductions, settlements, stays } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { postTransaction, residentBalances } from "../ledger";
import { allocateSettlementOffset } from "../payments/allocate";
import {
  forbidden,
  idField,
  notFound,
  UUID,
  REASON_MAX,
  validation,
  type SettlementDeps,
} from "./common";

/*
 * Submit, dispute, return and approve (F10.2, A6, ADR-006): maker-checker on a settlement. Lock
 * order everywhere: resident, then the settlement. Approval recomputes the figures under those
 * locks, refuses if they differ from what the approver saw, stores them and posts the deductions
 * and the dues offset to the ledger in one `settlement` transaction (D8).
 */

const settlementId = idField;
const optionalNote = z
  .string()
  .trim()
  .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`)
  .transform((value) => (value === "" ? undefined : value))
  .optional();
const reasonField = (max: number) =>
  z
    .string({ error: "Give a reason." })
    .trim()
    .min(1, "Give a reason.")
    .max(max, `Use at most ${max} characters.`);

type Row = typeof settlements.$inferSelect;

/**
 * Loads a settlement under the lock order: the row (to find the resident), the resident row,
 * then the settlement `FOR UPDATE`. A record the caller can't see is `NOT_FOUND`.
 */
async function lockSettlement(
  tx: Transaction,
  ctx: AuthzCtx,
  id: string,
  permission: "checkout.manage" | "settlement.approve",
): Promise<{ row: Row; residentUserId: string | null }> {
  if (!UUID.test(id)) throw notFound();
  const [seen] = await tx
    .select()
    .from(settlements)
    .where(and(eq(settlements.id, id), eq(settlements.orgId, ctx.orgId)));
  if (!seen) throw notFound();
  const [resident] = await tx
    .select({ id: residents.id, userId: residents.userId })
    .from(residents)
    .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
    .for("update");
  if (!resident) throw notFound();
  authorize(ctx, permission, {
    orgId: ctx.orgId,
    propertyId: seen.propertyId,
    residentUserId: resident.userId,
  });
  const [row] = await tx.select().from(settlements).where(eq(settlements.id, id)).for("update");
  if (!row) throw notFound();
  return { row, residentUserId: resident.userId };
}

async function deductionTotal(tx: Transaction, orgId: string, id: string): Promise<number[]> {
  const rows = await tx
    .select({ amount: settlementDeductions.amountPaise })
    .from(settlementDeductions)
    .where(and(eq(settlementDeductions.settlementId, id), eq(settlementDeductions.orgId, orgId)));
  return rows.map((r) => r.amount);
}

function exceeds(): AppError {
  return new AppError(
    "DEDUCTIONS_EXCEED_DEPOSIT",
    "The deductions are more than the deposit held.",
    {
      deductions: ["The deductions are more than the deposit held."],
    },
  );
}

function invalid(message: string): AppError {
  return new AppError("INVALID_TRANSITION", message);
}

/** The resident's user, to notify; null for a resident without a portal login. */
async function notifyResident(
  tx: Transaction,
  ctx: AuthzCtx,
  userId: string | null,
  title: string,
  dedupKey: string,
  now: Date,
) {
  if (!userId) return;
  await notify(tx, ctx, {
    userIds: [userId],
    kind: "checkout_update",
    title,
    link: "/portal/checkout",
    dedupKey,
    now,
  });
}

// ---------------------------------------------------------------------------------------------

export const submitSettlementSchema = z.strictObject({ settlementId, note: optionalNote });

export interface SettlementTransition {
  settlementId: string;
  status: Row["status"];
}

/**
 * `submitSettlement` (`checkout.manage`, staff only, AC11): from `draft` or `returned`; the stay
 * must have exited (`EXIT_NOT_CONFIRMED`, D4), an inspection must be recorded
 * (`VALIDATION_FAILED`), the deductions must fit the live deposit. Freezes the deductions, tells
 * the resident, audits `settlement.submitted`.
 */
export async function submitSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof submitSettlementSchema>,
  deps: SettlementDeps = {},
): Promise<SettlementTransition> {
  const input = submitSettlementSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "all") throw forbidden();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const now = clock.now();
      const { row, residentUserId } = await lockSettlement(
        tx,
        ctx,
        input.settlementId,
        "checkout.manage",
      );
      if (row.status !== "draft" && row.status !== "returned") {
        throw invalid("Only a draft or returned settlement can be submitted.");
      }
      const [stay] = await tx.select().from(stays).where(eq(stays.id, row.stayId));
      if (!stay || stay.exitedAt === null) {
        throw new AppError(
          "EXIT_NOT_CONFIRMED",
          "Confirm the resident's exit before submitting the settlement.",
        );
      }
      const items = (row.inspectionItems ?? []) as unknown[];
      if (items.length === 0 && !row.inspectionNotes) {
        throw validation("inspection", "Record the room inspection first.");
      }
      const amounts = await deductionTotal(tx, ctx.orgId, row.id);
      const balances = await residentBalances(tx, ctx.orgId, row.residentId);
      if (amounts.reduce((a, b) => a + b, 0) > balances.depositHeldPaise) throw exceeds();

      const count = row.submissionCount + 1;
      await tx
        .update(settlements)
        .set({
          status: "pending_approval",
          submittedBy: ctx.userId,
          submittedRole: ctx.role,
          submittedAt: now,
          submissionCount: count,
          updatedAt: now,
        })
        .where(eq(settlements.id, row.id));
      await notifyResident(
        tx,
        ctx,
        residentUserId,
        "Your move-out settlement is ready to review",
        `settlement:${row.id}:submitted:${count}`,
        now,
      );
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "settlement.submitted",
        entity: { type: "settlement", id: row.id },
        propertyId: row.propertyId,
        reason: input.note ?? null,
        before: { status: row.status },
        after: { status: "pending_approval", submissionCount: count, stayId: row.stayId },
      });
      return { settlementId: row.id, status: "pending_approval" };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------

export const disputeSettlementSchema = z.strictObject({
  settlementId,
  reason: reasonField(1000),
});

/**
 * `disputeSettlement` (a resident, for their own settlement, AC11): only while it waits for
 * approval (`INVALID_TRANSITION`); staff are `FORBIDDEN`. Approval is blocked until staff answer.
 */
export async function disputeSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof disputeSettlementSchema>,
  deps: SettlementDeps = {},
): Promise<SettlementTransition> {
  const input = disputeSettlementSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "own") throw forbidden();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const now = clock.now();
      const { row } = await lockSettlement(tx, ctx, input.settlementId, "checkout.manage");
      if (row.status !== "pending_approval") {
        throw invalid("Only a settlement that is waiting for approval can be disputed.");
      }
      await tx
        .update(settlements)
        .set({ status: "disputed", disputeReason: input.reason, disputedAt: now, updatedAt: now })
        .where(eq(settlements.id, row.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "settlement.disputed",
        entity: { type: "settlement", id: row.id },
        propertyId: row.propertyId,
        reason: input.reason,
        before: { status: "pending_approval" },
        after: { status: "disputed", stayId: row.stayId },
      });
      return { settlementId: row.id, status: "disputed" };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------

export const returnSettlementSchema = z.strictObject({ settlementId, reason: reasonField(500) });

/** `returnSettlement` (`settlement.approve`, AC11): `pending_approval` or `disputed` → `returned`. */
export async function returnSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof returnSettlementSchema>,
  deps: SettlementDeps = {},
): Promise<SettlementTransition> {
  const input = returnSettlementSchema.parse(rawInput);
  if (authorize(ctx, "settlement.approve") !== "all") throw forbidden();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const now = clock.now();
      const { row } = await lockSettlement(tx, ctx, input.settlementId, "settlement.approve");
      if (row.status !== "pending_approval" && row.status !== "disputed") {
        throw invalid("Only a submitted settlement can be returned.");
      }
      await tx
        .update(settlements)
        .set({ status: "returned", returnReason: input.reason, updatedAt: now })
        .where(eq(settlements.id, row.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "settlement.returned",
        entity: { type: "settlement", id: row.id },
        propertyId: row.propertyId,
        reason: input.reason,
        before: { status: row.status },
        after: { status: "returned", stayId: row.stayId },
      });
      return { settlementId: row.id, status: "returned" };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------

export const approveSettlementSchema = z.strictObject({
  settlementId,
  /** The refundable balance the approver saw. */
  expectedRefundablePaise: z.number({ error: "Reload the page and try again." }).int().min(0),
  note: optionalNote,
});

export interface ApprovedSettlement extends SettlementTransition {
  refundablePaise: number;
  ledgerTransactionId: string | null;
}

/**
 * `approveSettlement` (`settlement.approve`, AC12, AC13): only `pending_approval`. Under the
 * resident's and the settlement's locks it recomputes the figures: a refundable balance other
 * than `expectedRefundablePaise` is `SETTLEMENT_CHANGED` (nothing written); at or above
 * `APPROVAL_THRESHOLD_PAISE` the submitter can't approve (`SELF_APPROVAL_NOT_ALLOWED`). It stores
 * the figures (set once), posts one `settlement` ledger transaction (deposit liability +(Q+O),
 * revenue_deductions −Q, receivable −O; none when both are 0), writes the offset onto the
 * invoices it pays as allocations sourced from the settlement (ADR-033) and ends `approved`, or
 * `closed` when nothing is left to refund.
 */
export async function approveSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof approveSettlementSchema>,
  deps: SettlementDeps = {},
): Promise<ApprovedSettlement> {
  const input = approveSettlementSchema.parse(rawInput);
  if (authorize(ctx, "settlement.approve") !== "all") throw forbidden();
  const clock = deps.clock ?? systemClock;
  const threshold = deps.limits?.APPROVAL_THRESHOLD_PAISE ?? env().APPROVAL_THRESHOLD_PAISE;
  return withTenant(
    ctx,
    async (tx) => {
      const now = clock.now();
      const { row, residentUserId } = await lockSettlement(
        tx,
        ctx,
        input.settlementId,
        "settlement.approve",
      );
      if (row.status !== "pending_approval") {
        throw invalid("Only a settlement that is waiting for approval can be approved.");
      }
      const amounts = await deductionTotal(tx, ctx.orgId, row.id);
      const balances = await residentBalances(tx, ctx.orgId, row.residentId);
      const figures = settlementFigures({
        depositHeld: balances.depositHeldPaise,
        dues: balances.duesPaise,
        deductions: amounts,
      });
      if (figures.Q > figures.H) throw exceeds();
      if (figures.R !== input.expectedRefundablePaise) {
        throw new AppError(
          "SETTLEMENT_CHANGED",
          "The figures changed. Check them and approve again.",
        );
      }
      if (figures.R >= threshold && row.submittedBy === ctx.userId) {
        throw new AppError(
          "SELF_APPROVAL_NOT_ALLOWED",
          "A second person must approve a settlement of this size.",
        );
      }

      let ledgerTransactionId: string | null = null;
      if (figures.Q > 0 || figures.O > 0) {
        ledgerTransactionId = await postTransaction(tx, {
          orgId: ctx.orgId,
          residentId: row.residentId,
          type: "settlement",
          source: { type: "settlement", id: row.id },
          memo: "Deposit settlement",
          createdBy: ctx.userId,
          entries: [
            { account: "deposit_liability", amountPaise: figures.Q + figures.O },
            { account: "revenue_deductions", amountPaise: -figures.Q },
            { account: "receivable", amountPaise: -figures.O },
          ],
        });
      }
      // The offset pays invoices: write it on them, so they stop asking for money (AC15).
      await allocateSettlementOffset(tx, {
        orgId: ctx.orgId,
        residentId: row.residentId,
        settlementId: row.id,
        amountPaise: figures.O,
      });
      const status = figures.R === 0 ? "closed" : "approved";
      await tx
        .update(settlements)
        .set({
          status,
          depositHeldPaise: figures.H,
          deductionsPaise: figures.Q,
          duesOffsetPaise: figures.O,
          creditDuePaise: figures.C,
          refundablePaise: figures.R,
          remainingDuesPaise: figures.U,
          approvedBy: ctx.userId,
          approvedAt: now,
          ledgerTransactionId,
          updatedAt: now,
        })
        .where(eq(settlements.id, row.id));
      await notifyResident(
        tx,
        ctx,
        residentUserId,
        "Your move-out settlement was approved",
        `settlement:${row.id}:approved`,
        now,
      );
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "settlement.approved",
        entity: { type: "settlement", id: row.id },
        propertyId: row.propertyId,
        reason: input.note ?? null,
        before: { status: "pending_approval" },
        after: {
          status,
          stayId: row.stayId,
          depositHeldPaise: figures.H,
          deductionsPaise: figures.Q,
          duesOffsetPaise: figures.O,
          creditDuePaise: figures.C,
          refundablePaise: figures.R,
          remainingDuesPaise: figures.U,
          ledgerTransactionId,
        },
      });
      return { settlementId: row.id, status, refundablePaise: figures.R, ledgerTransactionId };
    },
    deps.database ?? db(),
  );
}
