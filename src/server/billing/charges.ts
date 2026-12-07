import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit/record";
import { loadStay } from "../allocation/common";
import { db } from "../db/client";
import { chargeTemplates, CHARGE_KIND_VALUES, stayCharges, stays } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { assertPropertyWritable } from "../inventory/common";
import {
  PAISE_MAX,
  UUID,
  clockOf,
  dateField,
  idField,
  idempotencyKeyField,
  notFound,
  uniqueViolation,
  validation,
  type BillingDeps,
} from "./common";
import { loadCoverage } from "./coverage";

/*
 * Charge templates and stay charges (spec F7.2, A84): recurring monthly fees, extras, discounts
 * and concessions with effective dates. The cycle run bills them like rent; nothing here touches
 * an issued invoice (a charge dated before the stay's coverage applies only from the coverage).
 */

const paise = (label: string) =>
  z
    .number({ error: `Enter ${label}.` })
    .int("Use whole paise.")
    .min(1, "The amount must be more than 0.")
    .max(PAISE_MAX, "That amount is too large.");

const chargeKind = z.enum(CHARGE_KIND_VALUES, {
  error: "Choose fee, extra, discount or concession.",
});
const nameField = z
  .string({ error: "Enter a name." })
  .trim()
  .min(1, "Enter a name.")
  .max(80, "Use at most 80 characters.");

/** Create (`propertyId`) or change (`templateId`) a template. */
export const upsertChargeTemplateSchema = z.union([
  z.strictObject({
    propertyId: idField,
    name: nameField,
    kind: chargeKind,
    monthlyPaise: paise("the monthly amount"),
  }),
  z.strictObject({
    templateId: idField,
    name: nameField,
    kind: chargeKind,
    monthlyPaise: paise("the monthly amount"),
  }),
]);

export const archiveChargeTemplateSchema = z.strictObject({ templateId: idField });

export type TemplateRecord = typeof chargeTemplates.$inferSelect;

function templateSnapshot(row: TemplateRecord) {
  return {
    name: row.name,
    kind: row.kind,
    monthlyPaise: row.monthlyPaise,
    archived: row.archivedAt !== null,
  };
}

async function loadTemplate(
  tx: Transaction,
  ctx: AuthzCtx,
  templateId: string,
): Promise<TemplateRecord> {
  if (!UUID.test(templateId)) throw notFound();
  const [row] = await tx
    .select()
    .from(chargeTemplates)
    .where(and(eq(chargeTemplates.id, templateId), eq(chargeTemplates.orgId, ctx.orgId)))
    .for("update");
  if (!row) throw notFound();
  return row;
}

export interface SavedTemplate {
  templateId: string;
  created: boolean;
}

/**
 * `upsertChargeTemplate` (`billing.configure`, AC13): creates a template for a property or
 * changes one (name, kind, amount). A name already used by an active template of the property is
 * `NAME_TAKEN`; an archived template can't be changed (`INVALID_TRANSITION`). Charges already
 * attached keep their own copy of the amount. Audited `charge_template.saved`.
 */
export async function upsertChargeTemplate(
  ctx: AuthzCtx,
  rawInput: z.input<typeof upsertChargeTemplateSchema>,
  deps: BillingDeps = {},
): Promise<SavedTemplate> {
  const input = upsertChargeTemplateSchema.parse(rawInput);
  const now = clockOf(deps).now();
  try {
    return await withTenant(
      ctx,
      async (tx): Promise<SavedTemplate> => {
        if ("templateId" in input) {
          const current = await loadTemplate(tx, ctx, input.templateId);
          await assertPropertyWritable(tx, ctx, "billing.configure", current.propertyId);
          if (current.archivedAt) {
            throw new AppError(
              "INVALID_TRANSITION",
              "This template is archived and can't be changed.",
            );
          }
          const [after] = await tx
            .update(chargeTemplates)
            .set({
              name: input.name,
              kind: input.kind,
              monthlyPaise: input.monthlyPaise,
              updatedAt: now,
            })
            .where(eq(chargeTemplates.id, current.id))
            .returning();
          await recordAudit(tx, {
            orgId: ctx.orgId,
            actor: { userId: ctx.userId, role: ctx.role },
            action: "charge_template.saved",
            entity: { type: "charge_template", id: current.id },
            propertyId: current.propertyId,
            before: templateSnapshot(current),
            after: templateSnapshot(after!),
          });
          return { templateId: current.id, created: false };
        }
        await assertPropertyWritable(tx, ctx, "billing.configure", input.propertyId);
        const [row] = await tx
          .insert(chargeTemplates)
          .values({
            orgId: ctx.orgId,
            propertyId: input.propertyId,
            name: input.name,
            kind: input.kind,
            monthlyPaise: input.monthlyPaise,
            createdBy: ctx.userId,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "charge_template.saved",
          entity: { type: "charge_template", id: row!.id },
          propertyId: row!.propertyId,
          after: templateSnapshot(row!),
        });
        return { templateId: row!.id, created: true };
      },
      deps.database ?? db(),
    );
  } catch (error) {
    // The unique index decides who wins a race; the user sees the specific code.
    if (uniqueViolation(error) === "charge_templates_active_name_key") {
      throw new AppError("NAME_TAKEN", "Another active template of this property has that name.", {
        name: ["Another active template of this property has that name."],
      });
    }
    throw error;
  }
}

/**
 * `archiveChargeTemplate` (`billing.configure`): an archived template can't be attached any more;
 * charges already attached keep running. Already archived → `INVALID_TRANSITION`. Audited
 * `charge_template.archived`.
 */
export async function archiveChargeTemplate(
  ctx: AuthzCtx,
  rawInput: z.input<typeof archiveChargeTemplateSchema>,
  deps: BillingDeps = {},
): Promise<{ templateId: string }> {
  const input = archiveChargeTemplateSchema.parse(rawInput);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const current = await loadTemplate(tx, ctx, input.templateId);
      await assertPropertyWritable(tx, ctx, "billing.configure", current.propertyId);
      if (current.archivedAt) {
        throw new AppError("INVALID_TRANSITION", "This template is already archived.");
      }
      const [after] = await tx
        .update(chargeTemplates)
        .set({ archivedAt: now, updatedAt: now })
        .where(eq(chargeTemplates.id, current.id))
        .returning();
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "charge_template.archived",
        entity: { type: "charge_template", id: current.id },
        propertyId: current.propertyId,
        before: templateSnapshot(current),
        after: templateSnapshot(after!),
      });
      return { templateId: current.id };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------

/** From a template, or custom: exactly one of the two. */
const stayChargeBase = {
  stayId: idField,
  effectiveFrom: dateField("the start date"),
  effectiveTo: dateField("the end date").optional(),
  idempotencyKey: idempotencyKeyField,
};
export const addStayChargeSchema = z
  .union([
    z.strictObject({ ...stayChargeBase, templateId: idField }),
    z.strictObject({
      ...stayChargeBase,
      kind: chargeKind,
      description: z
        .string({ error: "Describe the charge." })
        .trim()
        .min(1, "Describe the charge.")
        .max(120, "Use at most 120 characters."),
      monthlyPaise: paise("the monthly amount"),
    }),
  ])
  .refine((value) => value.effectiveTo === undefined || value.effectiveTo > value.effectiveFrom, {
    path: ["effectiveTo"],
    error: "The end date must be after the start date.",
  });

export const endStayChargeSchema = z.strictObject({
  stayChargeId: idField,
  effectiveTo: dateField("the end date"),
});

export interface AddedStayCharge {
  stayChargeId: string;
  /** A retry with the same key returns the first charge. */
  existing: boolean;
  /**
   * The end of the days of this stay already invoiced, or null. A charge dated before it applies
   * only from it: issued periods change by adjustment only.
   */
  billedThrough: string | null;
}

/** The first day of a stay (the lower bound of its period). */
async function stayStart(tx: Transaction, stayId: string): Promise<string> {
  // `lower()` of a daterange is its first day.
  const { rows } = await tx.execute<{ start: string }>(
    sql`select lower(period)::text as start from stays where id = ${stayId}`,
  );
  return rows[0]!.start;
}

/**
 * `addStayCharge` (`billing.configure`, AC13): attaches a recurring monthly charge, from a
 * template or custom, to a checked-in or expected stay. The start can't precede the stay's start
 * (`VALIDATION_FAILED`); a stay that ended, was cancelled or is a hold is `INVALID_TRANSITION`,
 * as is an archived template. A retry with the same key returns the first charge. Audited
 * `stay_charge.added`. It changes no issued invoice.
 */
export async function addStayCharge(
  ctx: AuthzCtx,
  rawInput: z.input<typeof addStayChargeSchema>,
  deps: BillingDeps = {},
): Promise<AddedStayCharge> {
  const input = addStayChargeSchema.parse(rawInput);
  const find = (tx: Transaction) =>
    tx
      .select()
      .from(stayCharges)
      .where(
        and(eq(stayCharges.orgId, ctx.orgId), eq(stayCharges.idempotencyKey, input.idempotencyKey)),
      );
  const database = deps.database ?? db();
  try {
    return await withTenant(
      ctx,
      async (tx): Promise<AddedStayCharge> => {
        const stay = await loadStay(tx, ctx, "billing.configure", input.stayId, "update");
        const [first] = await find(tx);
        if (first) {
          if (first.stayId !== stay.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          const billed = (await loadCoverage(tx, ctx.orgId, [stay.id])).get(stay.id) ?? null;
          return { stayChargeId: first.id, existing: true, billedThrough: billed };
        }
        if (stay.kind !== "stay" || stay.status !== "active") {
          throw new AppError(
            "INVALID_TRANSITION",
            stay.kind === "hold"
              ? "A hold can't have charges. Assign the bed first."
              : "This stay has ended or was cancelled, so it can't take new charges.",
          );
        }
        const start = await stayStart(tx, stay.id);
        if (input.effectiveFrom < start) {
          throw validation("effectiveFrom", "The charge can't start before the stay does.");
        }

        let kind: (typeof CHARGE_KIND_VALUES)[number];
        let description: string;
        let monthlyPaise: number;
        let templateId: string | null = null;
        if ("templateId" in input) {
          if (!UUID.test(input.templateId)) throw notFound();
          const [template] = await tx
            .select()
            .from(chargeTemplates)
            .where(
              and(eq(chargeTemplates.id, input.templateId), eq(chargeTemplates.orgId, ctx.orgId)),
            );
          if (!template || template.propertyId !== stay.propertyId) {
            // Another organisation's template and another property's are both "not found".
            throw notFound();
          }
          if (template.archivedAt) {
            throw new AppError(
              "INVALID_TRANSITION",
              "This template is archived and can't be attached.",
            );
          }
          kind = template.kind;
          description = template.name;
          monthlyPaise = template.monthlyPaise;
          templateId = template.id;
        } else {
          ({ kind, description, monthlyPaise } = input);
        }

        const [row] = await tx
          .insert(stayCharges)
          .values({
            orgId: ctx.orgId,
            stayId: stay.id,
            templateId,
            kind,
            description,
            monthlyPaise,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            idempotencyKey: input.idempotencyKey,
            createdBy: ctx.userId,
          })
          .returning();
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "stay_charge.added",
          entity: { type: "stay_charge", id: row!.id },
          propertyId: stay.propertyId,
          after: {
            stayId: stay.id,
            kind,
            description,
            monthlyPaise,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            templateId,
          },
        });
        const billed = (await loadCoverage(tx, ctx.orgId, [stay.id])).get(stay.id) ?? null;
        return { stayChargeId: row!.id, existing: false, billedThrough: billed };
      },
      database,
    );
  } catch (error) {
    // A concurrent retry with the same key won the insert: return its charge.
    if (uniqueViolation(error) === "stay_charges_org_idempotency_key") {
      const [first] = await withTenant(ctx, (tx) => find(tx), database);
      if (first && first.stayId === input.stayId) {
        return { stayChargeId: first.id, existing: true, billedThrough: null };
      }
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}

/**
 * `endStayCharge` (`billing.configure`): ends an open-ended charge on a date after its start (the
 * first day it no longer applies). A charge is never deleted. One that already has an end →
 * `INVALID_TRANSITION`. Days already invoiced are not changed. Audited `stay_charge.ended`.
 */
export async function endStayCharge(
  ctx: AuthzCtx,
  rawInput: z.input<typeof endStayChargeSchema>,
  deps: BillingDeps = {},
): Promise<{ stayChargeId: string }> {
  const input = endStayChargeSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      if (!UUID.test(input.stayChargeId)) throw notFound();
      const [charge] = await tx
        .select()
        .from(stayCharges)
        .where(and(eq(stayCharges.id, input.stayChargeId), eq(stayCharges.orgId, ctx.orgId)))
        .for("update");
      if (!charge) throw notFound();
      const [stay] = await tx
        .select({ propertyId: stays.propertyId })
        .from(stays)
        .where(and(eq(stays.id, charge.stayId), eq(stays.orgId, ctx.orgId)));
      // The role, then the scope of the stay's property (outside it the charge is not found).
      authorize(ctx, "billing.configure", { orgId: ctx.orgId, propertyId: stay!.propertyId });
      if (charge.effectiveTo !== null) {
        throw new AppError("INVALID_TRANSITION", "This charge has already ended.");
      }
      if (input.effectiveTo <= charge.effectiveFrom) {
        throw validation("effectiveTo", "The end date must be after the day the charge started.");
      }
      await tx
        .update(stayCharges)
        .set({ effectiveTo: input.effectiveTo, endedBy: ctx.userId })
        .where(eq(stayCharges.id, charge.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "stay_charge.ended",
        entity: { type: "stay_charge", id: charge.id },
        propertyId: stay!.propertyId,
        before: { effectiveTo: null },
        after: { effectiveTo: input.effectiveTo },
      });
      return { stayChargeId: charge.id };
    },
    deps.database ?? db(),
  );
}
