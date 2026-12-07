import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { UUID, clockOf, notFound, type BillingDeps } from "../billing/common";
import { db } from "../db/client";
import { payments, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { reasonField } from "../inventory/common";
import { reverseTransaction } from "../ledger/post";
import { applyCredit, lockOpenInvoices, releaseAllOfPayment } from "./allocate";
import { notifyResident, requireStaff } from "./record";

export const reversePaymentSchema = z.strictObject({
  paymentId: z.string().max(64),
  reason: reasonField,
});

export interface ReversedPayment {
  paymentId: string;
  receiptNumber: string;
}

/**
 * Reverses a succeeded payment inside the caller's transaction (spec F9.3): posts the reverse of
 * its ledger transaction once, releases every live allocation wherever the money went, recomputes
 * the invoices (then applies any other credit still waiting), marks the payment `reversed` with
 * who, when and why, and tells the resident. The payment and its receipt stay. The caller has
 * locked the resident and the invoices, and holds the payment's row lock.
 */
export async function reversePaymentInTx(
  tx: Transaction,
  payment: typeof payments.$inferSelect,
  actor: { userId: string | null; role: string | null },
  reason: string,
  now: Date,
  options: { audit?: { requestId?: string | null } } = {},
): Promise<void> {
  // The status first: the credit applied after the release must not come from this payment.
  await tx
    .update(payments)
    .set({ status: "reversed", reversedAt: now, reversedBy: actor.userId, reverseReason: reason })
    .where(eq(payments.id, payment.id));
  await reverseTransaction(tx, payment.orgId, payment.ledgerTransactionId!, {
    createdBy: actor.userId,
    memo: `Reverses ${payment.receiptNumber}`,
  });
  await releaseAllOfPayment(tx, payment.id, { userId: actor.userId, reason: "payment_reversed" });
  await applyCredit(tx, payment.orgId, payment.residentId, payment.propertyId);
  await recordAudit(tx, {
    orgId: payment.orgId,
    actor: actor.userId ? { userId: actor.userId, role: actor.role ?? "system" } : null,
    action: "payment.reversed",
    entity: { type: "payment", id: payment.id },
    propertyId: payment.propertyId,
    reason,
    before: { status: "succeeded", receiptNumber: payment.receiptNumber },
    after: { status: "reversed", amountPaise: payment.amountPaise, method: payment.method },
    requestId: options.audit?.requestId,
  });
  await notifyResident(
    tx,
    { orgId: payment.orgId, userId: actor.userId ?? "" },
    {
      residentId: payment.residentId,
      title: `Payment reversed: ${payment.receiptNumber}`,
      paymentId: payment.id,
      event: "reversed",
      now,
    },
  );
}

/**
 * `reversePayment` (`payment.reverse`, AC9): an owner or accountant reverses a succeeded offline
 * payment with a reason. Errors `ALREADY_REVERSED` (a second reversal), `INVALID_TRANSITION` (an
 * online payment: only the provider reverses it, through a verified event; or one that never
 * succeeded), `VALIDATION_FAILED` (no reason), `NOT_FOUND` (another organisation's payment or a
 * property outside the scope), `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function reversePayment(
  ctx: AuthzCtx,
  rawInput: z.input<typeof reversePaymentSchema>,
  deps: BillingDeps = {},
): Promise<ReversedPayment> {
  const input = reversePaymentSchema.parse(rawInput);
  requireStaff(ctx, "payment.reverse");
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if (!UUID.test(input.paymentId)) throw notFound();
      const [seen] = await tx
        .select({
          id: payments.id,
          propertyId: payments.propertyId,
          residentId: payments.residentId,
        })
        .from(payments)
        .where(and(eq(payments.id, input.paymentId), eq(payments.orgId, ctx.orgId)));
      if (!seen) throw notFound();
      authorize(ctx, "payment.reverse", { orgId: ctx.orgId, propertyId: seen.propertyId });
      // Lock order: the resident, the invoices, then the payment.
      await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
        .for("update");
      await lockOpenInvoices(tx, ctx.orgId, seen.residentId, seen.propertyId);
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, seen.id))
        .for("update");
      if (!payment) throw notFound();
      if (payment.status === "reversed") {
        throw new AppError("ALREADY_REVERSED", "This payment has already been reversed.");
      }
      if (payment.method === "online") {
        throw new AppError(
          "INVALID_TRANSITION",
          "An online payment can only be reversed by the payment provider.",
        );
      }
      if (payment.status !== "succeeded") {
        throw new AppError("INVALID_TRANSITION", "Only a received payment can be reversed.");
      }
      await reversePaymentInTx(
        tx,
        payment,
        { userId: ctx.userId, role: ctx.role },
        input.reason,
        now,
      );
      return { paymentId: payment.id, receiptNumber: payment.receiptNumber! };
    },
    deps.database ?? db(),
  );
}
