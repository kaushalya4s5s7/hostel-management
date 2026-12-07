import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { notify } from "../communications";
import { db } from "../db/client";
import { properties, refunds, residents, settlements } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { postTransaction, residentBalances } from "../ledger";
import {
  dateField,
  forbidden,
  idempotencyKeyField,
  idField,
  notFound,
  UUID,
  uniqueViolation,
  validation,
  type SettlementDeps,
} from "./common";

/*
 * The refund (F10 AC, ADR-008): recorded once per settlement, for exactly the refundable balance.
 * Lock order: resident, then settlement. The payout is a record only (no provider call).
 */

export const recordRefundSchema = z.strictObject({
  settlementId: idField,
  amountPaise: z
    .number({ error: "Enter the amount." })
    .int("Enter the amount in whole paise.")
    .min(1, "Enter an amount above zero.")
    .max(1_000_000_000_000, "That amount is too large."),
  method: z.enum(["cash", "bank_transfer", "upi"], { error: "Choose how it was paid." }),
  reference: z
    .string()
    .trim()
    .max(100, "Use at most 100 characters.")
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  paidOn: dateField("the date it was paid"),
  idempotencyKey: idempotencyKeyField,
});

export interface RecordedRefund {
  refundId: string;
  settlementId: string;
  amountPaise: number;
  /** True when a retry with the same key returned the first refund. */
  existing: boolean;
}

function resultOf(row: typeof refunds.$inferSelect, existing: boolean): RecordedRefund {
  return {
    refundId: row.id,
    settlementId: row.settlementId,
    amountPaise: row.amountPaise,
    existing,
  };
}

/**
 * `recordRefund` (`settlement.refund`, AC14): the settlement must be `approved` (`NOT_APPROVED`;
 * one already refunded is `ALREADY_REFUNDED`). The amount must equal the refundable balance (more:
 * `REFUND_EXCEEDS_BALANCE`, less: `VALIDATION_FAILED`); a bank transfer or UPI needs a reference;
 * the paid date can't be in the future. Posts one `refund` ledger transaction
 * (`deposit_liability +(H − Q − O)`, `receivable +C`, `cash_clearing −R`), checks the resident's
 * deposit liability balance is still at most 0, ends the settlement `refunded`, tells the
 * resident and audits `refund.recorded`. A retry with the same key returns the first refund.
 */
export async function recordRefund(
  ctx: AuthzCtx,
  rawInput: z.input<typeof recordRefundSchema>,
  deps: SettlementDeps = {},
): Promise<RecordedRefund> {
  const input = recordRefundSchema.parse(rawInput);
  if (authorize(ctx, "settlement.refund") !== "all") throw forbidden();
  if (!UUID.test(input.settlementId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  const firstResult = () =>
    withTenant(
      ctx,
      async (tx) => {
        const [first] = await tx
          .select()
          .from(refunds)
          .where(
            and(eq(refunds.orgId, ctx.orgId), eq(refunds.idempotencyKey, input.idempotencyKey)),
          );
        return first && first.settlementId === input.settlementId ? resultOf(first, true) : null;
      },
      database,
    );

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<RecordedRefund> => {
        const now = clock.now();
        const [seen] = await tx
          .select()
          .from(settlements)
          .where(and(eq(settlements.id, input.settlementId), eq(settlements.orgId, ctx.orgId)));
        if (!seen) throw notFound();
        authorize(ctx, "settlement.refund", { orgId: ctx.orgId, propertyId: seen.propertyId });
        const [resident] = await tx
          .select({ id: residents.id, userId: residents.userId })
          .from(residents)
          .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
          .for("update");
        if (!resident) throw notFound();
        const [row] = await tx
          .select()
          .from(settlements)
          .where(eq(settlements.id, seen.id))
          .for("update");
        if (!row) throw notFound();

        const [retried] = await tx
          .select()
          .from(refunds)
          .where(
            and(eq(refunds.orgId, ctx.orgId), eq(refunds.idempotencyKey, input.idempotencyKey)),
          );
        if (retried) {
          if (retried.settlementId !== row.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return resultOf(retried, true);
        }

        if (row.status === "refunded") {
          throw new AppError(
            "ALREADY_REFUNDED",
            "A refund was already recorded for this settlement.",
          );
        }
        if (row.status === "closed") {
          throw new AppError("NOT_APPROVED", "Nothing to refund: this settlement is closed.");
        }
        if (row.status !== "approved" || row.refundablePaise === null) {
          throw new AppError("NOT_APPROVED", "Approve the settlement before recording the refund.");
        }
        const refundable = row.refundablePaise;
        if (input.amountPaise > refundable) {
          throw new AppError(
            "REFUND_EXCEEDS_BALANCE",
            "The refund is more than the refundable balance.",
            { amountPaise: ["The refund is more than the refundable balance."] },
          );
        }
        if (input.amountPaise < refundable) {
          throw validation("amountPaise", "Record the full refundable balance.");
        }
        if (input.method !== "cash" && !input.reference) {
          throw validation("reference", "Enter the payment reference.");
        }
        const [property] = await tx
          .select({ timezone: properties.timezone })
          .from(properties)
          .where(and(eq(properties.id, row.propertyId), eq(properties.orgId, ctx.orgId)));
        if (input.paidOn > propertyDate(now, property?.timezone ?? "Asia/Kolkata")) {
          throw validation("paidOn", "The payment date can't be in the future.");
        }

        const toDeposit = row.depositHeldPaise! - row.deductionsPaise! - row.duesOffsetPaise!;
        const credit = row.creditDuePaise!;
        const transactionId = await postTransaction(tx, {
          orgId: ctx.orgId,
          residentId: row.residentId,
          type: "refund",
          source: { type: "settlement", id: row.id },
          memo: "Deposit refund",
          createdBy: ctx.userId,
          entries: [
            { account: "deposit_liability", amountPaise: toDeposit },
            { account: "receivable", amountPaise: credit },
            { account: "cash_clearing", amountPaise: -refundable },
          ],
        });
        // Invariant 5 (doc 04): the deposit liability never goes above zero.
        const balances = await residentBalances(tx, ctx.orgId, row.residentId);
        if (balances.depositHeldPaise < 0) {
          throw new Error("refund would leave the deposit liability above zero");
        }
        const [created] = await tx
          .insert(refunds)
          .values({
            orgId: ctx.orgId,
            settlementId: row.id,
            amountPaise: refundable,
            method: input.method,
            reference: input.reference ?? null,
            paidOn: input.paidOn,
            recordedBy: ctx.userId,
            recordedRole: ctx.role,
            recordedAt: now,
            ledgerTransactionId: transactionId,
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        await tx
          .update(settlements)
          .set({ status: "refunded", updatedAt: now })
          .where(eq(settlements.id, row.id));
        if (resident.userId) {
          await notify(tx, ctx, {
            userIds: [resident.userId],
            kind: "checkout_update",
            title: "Your refund was recorded",
            link: "/portal/checkout",
            dedupKey: `settlement:${row.id}:refunded`,
            now,
          });
        }
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "refund.recorded",
          entity: { type: "refund", id: created!.id },
          propertyId: row.propertyId,
          // Never the reference (N6): the amount, the method and where it was posted.
          after: {
            settlementId: row.id,
            amountPaise: refundable,
            method: input.method,
            paidOn: input.paidOn,
            ledgerTransactionId: transactionId,
          },
        });
        return resultOf(created!, false);
      },
      database,
    );
  } catch (error) {
    if (uniqueViolation(error) === "refunds_settlement_unique") {
      const first = await firstResult();
      if (first) return first;
      throw new AppError("ALREADY_REFUNDED", "A refund was already recorded for this settlement.");
    }
    if (uniqueViolation(error) === "refunds_org_idempotency_key") {
      const first = await firstResult();
      if (first) return first;
    }
    throw error;
  }
}
