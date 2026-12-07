import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { PlannedLine } from "@/lib/billing/plan";
import { propertyDate } from "@/lib/dates";
import { db } from "../db/client";
import { chargeTemplates, invoices, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import type { AuthzCtx } from "../identity/authorize";
import { loadProperty } from "../inventory/common";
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
import { issueInvoice, loadPropertyContext } from "./engine";

/** Most lines on one ad-hoc invoice. */
export const ADHOC_MAX_LINES = 20;

const adhocLine = z.strictObject({
  kind: z.enum(["fee", "extra", "discount", "concession"], {
    error: "Choose fee, extra, discount or concession.",
  }),
  description: z
    .string({ error: "Describe the line." })
    .trim()
    .min(1, "Describe the line.")
    .max(120, "Use at most 120 characters."),
  amountPaise: z
    .number({ error: "Enter the amount." })
    .int("Use whole paise.")
    .min(1, "The amount must be more than 0.")
    .max(PAISE_MAX, "That amount is too large."),
  /** Optional: the template the line was picked from (it must be an active one of the property). */
  templateId: idField.optional(),
});

export const issueAdhocInvoiceSchema = z.strictObject({
  residentId: idField,
  propertyId: idField,
  dueDate: dateField("the due date"),
  lines: z
    .array(adhocLine)
    .min(1, "Add at least one line.")
    .max(ADHOC_MAX_LINES, `Use at most ${ADHOC_MAX_LINES} lines.`),
  idempotencyKey: idempotencyKeyField,
});

export interface IssuedAdhoc {
  invoiceId: string;
  number: string;
  totalPaise: number;
  /** A retry with the same key returns the first invoice. */
  existing: boolean;
}

/**
 * `issueAdhocInvoice` (`billing.invoice`, AC15): a one-off invoice for a resident who has or had
 * a checked-in stay in the property. Fees and extras add, discounts and concessions take off;
 * the total must not be negative (`VALIDATION_FAILED`), the due date not in the past
 * (`VALIDATION_FAILED`), a resident without a checked-in stay there is `VALIDATION_FAILED` and
 * an unknown or foreign one `NOT_FOUND`. It is issued at once: number, snapshot, ledger
 * transaction and audit `invoice.issued`. No late fee. A retry with the same key returns the
 * first invoice.
 */
export async function issueAdhocInvoice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof issueAdhocInvoiceSchema>,
  deps: BillingDeps = {},
): Promise<IssuedAdhoc> {
  const input = issueAdhocInvoiceSchema.parse(rawInput);
  const clock = clockOf(deps);
  const database = deps.database ?? db();
  const first = (tx: Transaction) =>
    tx
      .select({
        id: invoices.id,
        number: invoices.number,
        totalPaise: invoices.totalPaise,
        residentId: invoices.residentId,
      })
      .from(invoices)
      .where(and(eq(invoices.orgId, ctx.orgId), eq(invoices.idempotencyKey, input.idempotencyKey)));

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<IssuedAdhoc> => {
        // Lock order: the resident, then the sequence (inside issueInvoice).
        await loadProperty(tx, ctx, "billing.invoice", input.propertyId, "share");
        if (!UUID.test(input.residentId)) throw notFound();
        const [resident] = await tx
          .select()
          .from(residents)
          .where(and(eq(residents.id, input.residentId), eq(residents.orgId, ctx.orgId)))
          .for("update");
        if (!resident) throw notFound();

        const [seen] = await first(tx);
        if (seen) {
          if (seen.residentId !== resident.id) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return {
            invoiceId: seen.id,
            number: seen.number,
            totalPaise: seen.totalPaise,
            existing: true,
          };
        }

        const property = await loadPropertyContext(tx, ctx.orgId, input.propertyId);
        const today = propertyDate(clock.now(), property.timezone);
        if (input.dueDate < today) {
          throw validation("dueDate", "The due date can't be in the past.");
        }
        const { rows: stayRows } = await tx.execute<{ room: string; bed: string }>(sql`
          select r.number as room, b.code as bed
            from stays s join beds b on b.id = s.bed_id join rooms r on r.id = b.room_id
           where s.org_id = ${ctx.orgId} and s.property_id = ${property.id}
             and s.resident_id = ${resident.id} and s.kind = 'stay'
             and s.status in ('active', 'ended') and s.billing_start is not null
           order by s.billing_start desc limit 1`);
        if (stayRows.length === 0) {
          throw validation("residentId", "This resident has no checked-in stay at this property.");
        }

        for (const [index, line] of input.lines.entries()) {
          if (!line.templateId) continue;
          const [template] = UUID.test(line.templateId)
            ? await tx
                .select({
                  propertyId: chargeTemplates.propertyId,
                  archivedAt: chargeTemplates.archivedAt,
                })
                .from(chargeTemplates)
                .where(
                  and(
                    eq(chargeTemplates.id, line.templateId),
                    eq(chargeTemplates.orgId, ctx.orgId),
                  ),
                )
            : [];
          if (!template || template.propertyId !== property.id || template.archivedAt) {
            throw validation(
              `lines.${index}.templateId`,
              "Pick an active template of this property.",
            );
          }
        }

        const lines: PlannedLine[] = input.lines.map((line) => ({
          kind: line.kind,
          description: line.description,
          amountPaise:
            line.kind === "discount" || line.kind === "concession"
              ? -line.amountPaise
              : line.amountPaise,
          stayId: null,
          stayChargeId: null,
          periodFrom: null,
          periodTo: null,
          capped: false,
        }));
        const total = lines.reduce((sum, line) => sum + line.amountPaise, 0);
        if (total < 0) {
          throw validation(
            "lines",
            "The discounts are more than the charges. The total can't be negative.",
          );
        }

        const issued = await issueInvoice(tx, {
          property,
          residentId: resident.id,
          resident: { name: resident.fullName, phone: resident.phoneE164 },
          stayId: null,
          kind: "adhoc",
          periodStart: null,
          issueDate: today,
          dueDate: input.dueDate,
          lines,
          beds: [{ room: stayRows[0]!.room, bed: stayRows[0]!.bed }],
          lateFee: false,
          actor: { userId: ctx.userId, role: ctx.role },
          idempotencyKey: input.idempotencyKey,
          ledgerType: "charge",
          auditAction: "invoice.issued",
        });
        return {
          invoiceId: issued.id,
          number: issued.number,
          totalPaise: issued.totalPaise,
          existing: false,
        };
      },
      database,
    );
  } catch (error) {
    // A concurrent retry with the same key won the insert: return its invoice.
    if (uniqueViolation(error) === "invoices_org_idempotency_key") {
      const [seen] = await withTenant(ctx, (tx) => first(tx), database);
      if (seen && seen.residentId === input.residentId) {
        return {
          invoiceId: seen.id,
          number: seen.number,
          totalPaise: seen.totalPaise,
          existing: true,
        };
      }
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}
