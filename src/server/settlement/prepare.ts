import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import {
  CHECKLIST_CONDITIONS,
  DEDUCTION_CATEGORIES,
  EDITABLE_STATUSES,
  MAX_CHECKLIST_ITEMS,
  MAX_DEDUCTION_PAISE,
  MAX_DEDUCTIONS,
} from "@/lib/settlement";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import {
  documents,
  notices,
  residents,
  settlementDeductions,
  settlements,
  stays,
} from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { residentBalances } from "../ledger";
import {
  forbidden,
  idField,
  notFound,
  UUID,
  uniqueViolation,
  validation,
  type SettlementDeps,
} from "./common";

/*
 * Preparing a settlement (F10.2, spec checkout-and-settlement): the inspection and the itemised
 * deductions of a draft. Nothing is posted to the ledger here. Lock order: resident, stay, notice,
 * settlement.
 */

export type SettlementRecord = typeof settlements.$inferSelect;

const text = (label: string, max: number) =>
  z
    .string({ error: `Enter ${label}.` })
    .trim()
    .max(max, `Use at most ${max} characters.`);

export const prepareSettlementSchema = z.strictObject({
  stayId: idField,
  inspection: z.strictObject({
    items: z
      .array(
        z.strictObject({
          area: text("the area", 60).min(1, "Enter the area."),
          condition: z.enum(CHECKLIST_CONDITIONS, { error: "Choose a condition." }),
          note: text("a note", 300).optional(),
        }),
      )
      .max(MAX_CHECKLIST_ITEMS, `Use at most ${MAX_CHECKLIST_ITEMS} checklist items.`),
    notes: text("notes", 2000).optional(),
  }),
  deductions: z
    .array(
      z.strictObject({
        category: z.enum(DEDUCTION_CATEGORIES, { error: "Choose a category." }),
        description: text("a description", 120).min(1, "Enter a description."),
        amountPaise: z
          .number({ error: "Enter an amount." })
          .int("Enter an amount in whole paise.")
          .min(1, "Enter an amount above zero.")
          .max(MAX_DEDUCTION_PAISE, "That amount is too large."),
        evidenceDocumentId: idField.optional(),
      }),
    )
    .max(MAX_DEDUCTIONS, `Use at most ${MAX_DEDUCTIONS} deductions.`),
  /** Required when the settlement was disputed: shown to the resident. */
  disputeResponse: text("a response", 1000).optional(),
});

export interface PreparedSettlement {
  settlementId: string;
  status: "draft";
  deductionCount: number;
  deductionsPaise: number;
}

/** Loads the stay for staff: not found when it is not in the organisation or the scope. */
export async function staffStay(tx: Transaction, ctx: AuthzCtx, stayId: string) {
  const [stay] = await tx
    .select()
    .from(stays)
    .where(and(eq(stays.id, stayId), eq(stays.orgId, ctx.orgId)));
  if (!stay || stay.kind !== "stay") throw notFound();
  authorize(ctx, "checkout.manage", { orgId: ctx.orgId, propertyId: stay.propertyId });
  return stay;
}

/**
 * `prepareSettlement` (`checkout.manage`, staff only, AC8): creates the stay's settlement
 * (`draft`) or replaces the inspection and deductions of a draft, returned or disputed one (a
 * disputed one needs `disputeResponse`). The stay needs an active or completed notice. Deductions
 * above the live deposit held are `DEDUCTIONS_EXCEED_DEPOSIT`; an evidence file must belong to
 * this settlement. Audited as `settlement.prepared`.
 */
export async function prepareSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof prepareSettlementSchema>,
  deps: SettlementDeps = {},
): Promise<PreparedSettlement> {
  const input = prepareSettlementSchema.parse(rawInput);
  if (authorize(ctx, "checkout.manage") !== "all") throw forbidden();
  if (!UUID.test(input.stayId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  const attempt = () =>
    withTenant(
      ctx,
      async (tx): Promise<PreparedSettlement> => {
        const now = clock.now();
        const seen = await staffStay(tx, ctx, input.stayId);
        const [resident] = await tx
          .select()
          .from(residents)
          .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
          .for("update");
        if (!resident) throw notFound();
        await tx.select({ id: stays.id }).from(stays).where(eq(stays.id, seen.id)).for("update");
        const noticeRows = await tx
          .select({ id: notices.id, status: notices.status })
          .from(notices)
          .where(and(eq(notices.stayId, seen.id), ne(notices.status, "withdrawn")))
          .for("share");
        if (noticeRows.length === 0) {
          throw new AppError(
            "INVALID_TRANSITION",
            "Record the resident's notice before preparing a settlement.",
          );
        }
        const [existing] = await tx
          .select()
          .from(settlements)
          .where(and(eq(settlements.stayId, seen.id), ne(settlements.status, "cancelled")))
          .for("update");
        if (existing && !EDITABLE_STATUSES.includes(existing.status)) {
          throw new AppError(
            "INVALID_TRANSITION",
            "This settlement was submitted. Ask for it to be returned before changing it.",
          );
        }
        if (existing?.status === "disputed" && !input.disputeResponse) {
          throw validation("disputeResponse", "Answer the resident's dispute.");
        }

        const total = input.deductions.reduce((sum, d) => sum + d.amountPaise, 0);
        const balances = await residentBalances(tx, ctx.orgId, resident.id);
        if (total > balances.depositHeldPaise) {
          throw new AppError(
            "DEDUCTIONS_EXCEED_DEPOSIT",
            "The deductions are more than the deposit held.",
            { deductions: ["The deductions are more than the deposit held."] },
          );
        }

        let settlementId: string;
        const before = existing ? { status: existing.status } : null;
        if (existing) {
          settlementId = existing.id;
        } else {
          const [created] = await tx
            .insert(settlements)
            .values({
              orgId: ctx.orgId,
              propertyId: seen.propertyId,
              stayId: seen.id,
              residentId: resident.id,
              createdBy: ctx.userId,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: settlements.id });
          settlementId = created!.id;
        }

        // Evidence must be an uploaded file of this settlement.
        for (const deduction of input.deductions) {
          if (!deduction.evidenceDocumentId) continue;
          if (!UUID.test(deduction.evidenceDocumentId)) throw notFound();
          const [file] = await tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.id, deduction.evidenceDocumentId),
                eq(documents.orgId, ctx.orgId),
                eq(documents.ownerType, "settlement"),
                eq(documents.ownerId, settlementId),
                ne(documents.status, "pending_upload"),
              ),
            );
          if (!file) throw notFound();
        }

        await tx
          .delete(settlementDeductions)
          .where(
            and(
              eq(settlementDeductions.settlementId, settlementId),
              eq(settlementDeductions.orgId, ctx.orgId),
            ),
          );
        if (input.deductions.length > 0) {
          await tx.insert(settlementDeductions).values(
            input.deductions.map((d, position) => ({
              orgId: ctx.orgId,
              settlementId,
              category: d.category,
              description: d.description,
              amountPaise: d.amountPaise,
              evidenceDocumentId: d.evidenceDocumentId ?? null,
              position,
            })),
          );
        }
        await tx
          .update(settlements)
          .set({
            status: "draft",
            inspectionItems: input.inspection.items,
            inspectionNotes: input.inspection.notes ?? null,
            inspectedBy: ctx.userId,
            inspectedAt: now,
            ...(existing?.status === "disputed" ? { disputeResponse: input.disputeResponse } : {}),
            updatedAt: now,
          })
          .where(eq(settlements.id, settlementId));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "settlement.prepared",
          entity: { type: "settlement", id: settlementId },
          propertyId: seen.propertyId,
          before,
          after: {
            status: "draft",
            stayId: seen.id,
            residentId: resident.id,
            deductionCount: input.deductions.length,
            deductionsPaise: total,
            checklistItems: input.inspection.items.length,
          },
        });
        return {
          settlementId,
          status: "draft",
          deductionCount: input.deductions.length,
          deductionsPaise: total,
        };
      },
      database,
    );

  try {
    return await attempt();
  } catch (error) {
    // Two concurrent first prepares: the loser finds the winner's draft and replaces it.
    if (uniqueViolation(error) === "settlements_one_live_per_stay") return attempt();
    throw error;
  }
}
