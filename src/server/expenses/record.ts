import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { expenses } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { authorize } from "../identity/authorize";
import { assertPropertyWritable } from "../inventory/common";
import {
  clockOf,
  dateField,
  idempotencyKeyField,
  idField,
  uniqueViolation,
  validation,
  type ExpensesDeps,
} from "./common";
import {
  DESCRIPTION_MAX,
  EXPENSE_CATEGORY_VALUES,
  EXPENSE_MAX_PAISE,
  EXPENSE_MIN_DATE,
  EXPENSE_MODE_VALUES,
  VENDOR_MAX,
} from "./values";

/*
 * Recording an expense (F11.1, A134): money the organisation spent for a property. Append-only:
 * a correction is a void plus a new expense (voidExpense). The idempotency key makes a double
 * submit return the first expense and write nothing (ADR-008).
 */

const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

export const recordExpenseSchema = z.strictObject({
  propertyId: idField,
  category: z.enum(EXPENSE_CATEGORY_VALUES, { error: "Choose a category." }),
  vendor: z
    .string({ error: "Enter the vendor." })
    .trim()
    .min(1, "Enter the vendor.")
    .max(VENDOR_MAX, `Use at most ${VENDOR_MAX} characters.`),
  amountPaise: z
    .number({ error: "Enter the amount." })
    .int("Use whole paise.")
    .min(1, "Enter an amount above 0.")
    .max(EXPENSE_MAX_PAISE, "That amount is too large."),
  spentOn: dateField("the date").refine(
    (value) => value >= EXPENSE_MIN_DATE,
    "Enter a date from the year 2000 on.",
  ),
  mode: z.enum(EXPENSE_MODE_VALUES, { error: "Choose how it was paid." }),
  description: z.preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .max(DESCRIPTION_MAX, `Use at most ${DESCRIPTION_MAX} characters.`)
      .nullable()
      .default(null),
  ),
  idempotencyKey: idempotencyKeyField,
});

export interface RecordedExpense {
  expenseId: string;
  /** True when this is the result of an earlier request with the same idempotency key. */
  existing: boolean;
}

/**
 * `recordExpense` (`expense.manage`, AC9): the property must be active and in scope (archived →
 * `INVALID_TRANSITION`, outside scope → `NOT_FOUND`); `spentOn` is not after today in the
 * property's time zone. A retry with the same key returns the first expense. Audited as
 * `expense.recorded` with the property, amount and category (never vendor or description).
 */
export async function recordExpense(
  ctx: AuthzCtx,
  rawInput: z.input<typeof recordExpenseSchema>,
  deps: ExpensesDeps = {},
): Promise<RecordedExpense> {
  const input = recordExpenseSchema.parse(rawInput);
  authorize(ctx, "expense.manage");
  const database = deps.database ?? db();
  const firstWithKey = () =>
    withTenant(
      ctx,
      async (tx) => {
        const [row] = await tx
          .select({ id: expenses.id })
          .from(expenses)
          .where(
            and(eq(expenses.orgId, ctx.orgId), eq(expenses.idempotencyKey, input.idempotencyKey)),
          );
        return row?.id ?? null;
      },
      database,
    );
  try {
    return await withTenant(
      ctx,
      async (tx) => {
        const property = await assertPropertyWritable(
          tx,
          ctx,
          "expense.manage",
          input.propertyId,
          "share",
        );
        const [first] = await tx
          .select({ id: expenses.id })
          .from(expenses)
          .where(
            and(eq(expenses.orgId, ctx.orgId), eq(expenses.idempotencyKey, input.idempotencyKey)),
          );
        if (first) return { expenseId: first.id, existing: true };
        const today = propertyDate(clockOf(deps).now(), property.timezone);
        if (input.spentOn > today) {
          throw validation("spentOn", "The date can't be in the future.");
        }
        const [row] = await tx
          .insert(expenses)
          .values({
            orgId: ctx.orgId,
            propertyId: property.id,
            category: input.category,
            vendor: input.vendor,
            description: input.description,
            amountPaise: input.amountPaise,
            spentOn: input.spentOn,
            mode: input.mode,
            recordedBy: ctx.userId,
            idempotencyKey: input.idempotencyKey,
          })
          .returning({ id: expenses.id });
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "expense.recorded",
          entity: { type: "expense", id: row!.id },
          propertyId: property.id,
          // Never the vendor or description (N6): ids, amount and codes.
          after: {
            propertyId: property.id,
            amountPaise: input.amountPaise,
            category: input.category,
            mode: input.mode,
            spentOn: input.spentOn,
          },
        });
        return { expenseId: row!.id, existing: false };
      },
      database,
    );
  } catch (error) {
    // Two requests with one key raced: the unique key picked the winner (R58, ADR-008).
    if (uniqueViolation(error) === "expenses_org_idempotency_key") {
      const id = await firstWithKey();
      if (id) return { expenseId: id, existing: true };
    }
    throw error;
  }
}
