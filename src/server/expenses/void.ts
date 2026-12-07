import "server-only";
import { eq, and, isNull } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { expenses } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { reasonField } from "../inventory/common";
import { clockOf, idField, loadExpense, type ExpensesDeps } from "./common";

export const voidExpenseSchema = z.strictObject({ expenseId: idField, reason: reasonField });

/**
 * `voidExpense` (`expense.manage`, AC10): sets who, when and why; nothing else about an expense
 * ever changes and nothing is deleted (a database trigger). Voiding a void expense →
 * `INVALID_TRANSITION`. Audited as `expense.voided`.
 */
export async function voidExpense(
  ctx: AuthzCtx,
  rawInput: z.input<typeof voidExpenseSchema>,
  deps: ExpensesDeps = {},
): Promise<{ expenseId: string }> {
  const input = voidExpenseSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const expense = await loadExpense(tx, ctx, "expense.manage", input.expenseId, "update");
      if (expense.voidedAt !== null) {
        throw new AppError("INVALID_TRANSITION", "This expense is already void.");
      }
      const now = clockOf(deps).now();
      await tx
        .update(expenses)
        .set({ voidedAt: now, voidedBy: ctx.userId, voidReason: input.reason })
        .where(and(eq(expenses.id, expense.id), isNull(expenses.voidedAt)));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "expense.voided",
        entity: { type: "expense", id: expense.id },
        propertyId: expense.propertyId,
        reason: input.reason,
        before: { amountPaise: expense.amountPaise, category: expense.category },
        after: { voidedAt: now.toISOString() },
      });
      return { expenseId: expense.id };
    },
    deps.database ?? db(),
  );
}
