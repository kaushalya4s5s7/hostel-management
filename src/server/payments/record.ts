import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { needsReference, OFFLINE_METHODS, PAYMENT_MAX_PAISE } from "@/lib/payments/labels";
import { propertyDate } from "@/lib/dates";
import { recordAudit } from "../audit/record";
import {
  UUID,
  dateField,
  idempotencyKeyField,
  clockOf,
  notFound,
  validation,
} from "../billing/common";
import type { BillingDeps } from "../billing/common";
import { notify } from "../communications";
import { db } from "../db/client";
import { payments, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { uniqueViolation } from "../inventory/common";
import { insertAllocations } from "./allocate";
import { settlePayment } from "./settle";

/*
 * Offline payments (spec F8.1, F8.2): staff record money in hand; the payment is `succeeded` at
 * once, allocated, numbered, posted to the ledger, audited and announced to the resident in the
 * same transaction. `recordPaymentInTx` is the one write path of an offline payment (feature 12
 * calls it for historical payments).
 */

export const NOTE_MAX = 500;
export const REFERENCE_MAX = 64;
export const INVOICE_IDS_MAX = 20;

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters.`)
    .optional()
    .transform((value) => (value ? value : undefined));

export const recordOfflinePaymentSchema = z
  .strictObject({
    residentId: z.string().max(64),
    propertyId: z.string().max(64).optional(),
    amountPaise: z
      .number({ error: "Enter the amount." })
      .int("Enter the amount in whole paise.")
      .min(1, "The amount must be more than zero.")
      .max(PAYMENT_MAX_PAISE, "That amount is too large."),
    method: z.enum(OFFLINE_METHODS, { error: "Choose how it was paid." }),
    receivedOn: dateField("the date it was received"),
    reference: optionalText(REFERENCE_MAX, "The reference"),
    note: optionalText(NOTE_MAX, "The note"),
    proofDocumentId: z.string().max(64).optional(),
    invoiceIds: z
      .array(z.string().max(64))
      .max(INVOICE_IDS_MAX, "Pick at most 20 invoices.")
      .optional(),
    idempotencyKey: idempotencyKeyField,
  })
  .superRefine((value, context) => {
    if (needsReference(value.method) && !value.reference) {
      context.addIssue({
        code: "custom",
        path: ["reference"],
        message: "Enter the transaction reference (UTR).",
      });
    }
  });

export type RecordOfflinePaymentInput = z.input<typeof recordOfflinePaymentSchema>;

export interface RecordedPayment {
  paymentId: string;
  receiptNumber: string;
  amountPaise: number;
  /** A retry with the same key returns the first payment. */
  existing: boolean;
}

/** Staff only: a resident (◐) is refused with FORBIDDEN, as for every staff-side payment write. */
export function requireStaff(
  ctx: AuthzCtx,
  permission: "payment.record" | "payment.reverse",
): void {
  if (authorize(ctx, permission) !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}

/** The text a notice gives a resident: a fixed sentence, never the amount or a name. */
export async function residentUserOf(
  tx: Transaction,
  orgId: string,
  residentId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ userId: residents.userId })
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.orgId, orgId)));
  return row?.userId ?? null;
}

/** Tells the resident, if they have a portal account (A119). The actor is never notified. */
export async function notifyResident(
  tx: Transaction,
  ctx: { orgId: string; userId: string },
  input: {
    residentId: string;
    title: string;
    paymentId: string;
    event: string;
    now: Date;
  },
): Promise<void> {
  const userId = await residentUserOf(tx, ctx.orgId, input.residentId);
  if (!userId) return;
  await notify(tx, ctx, {
    userIds: [userId],
    kind: "payment",
    title: input.title,
    link: `/portal/payments/${input.paymentId}`,
    dedupKey: `payment:${input.paymentId}:${input.event}`,
    now: input.now,
  });
}

interface StayPlace {
  propertyId: string;
}

/** The property of the resident's current (else latest) checked-in stay. */
async function defaultProperty(
  tx: Transaction,
  orgId: string,
  residentId: string,
): Promise<StayPlace | undefined> {
  const { rows } = await tx.execute<{ property_id: string }>(sql`
    select property_id from stays
     where org_id = ${orgId} and resident_id = ${residentId} and kind = 'stay'
       and status in ('active', 'ended') and billing_start is not null
     order by (status = 'active') desc, billing_start desc limit 1`);
  return rows[0] ? { propertyId: rows[0].property_id } : undefined;
}

async function hasCheckedInStay(
  tx: Transaction,
  orgId: string,
  residentId: string,
  propertyId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from stays
     where org_id = ${orgId} and property_id = ${propertyId} and resident_id = ${residentId}
       and kind = 'stay' and status in ('active', 'ended') and billing_start is not null`);
  return Number(rows[0]!.n) > 0;
}

/** A write by the system rather than a member (the demo seed): no actor on the audit row. */
export interface SystemCaller {
  system: true;
  orgId: string;
}

export interface RecordPaymentCommand {
  residentId: string;
  propertyId?: string;
  amountPaise: number;
  /** `opening_balance` is the importer's (bulk-import-06): no notice, no stay needed. */
  method: (typeof OFFLINE_METHODS)[number] | "opening_balance";
  receivedOn: string;
  reference?: string;
  note?: string;
  proofDocumentId?: string;
  invoiceIds?: readonly string[];
  idempotencyKey: string;
}

/**
 * Records an offline payment inside the caller's tenant transaction. The caller has authorised
 * `payment.record` for staff. Locks the resident first, answers a retry with the first payment
 * (even with a different body, ADR-008), checks the stay and the date, then settles: allocation,
 * receipt number, ledger, the payment row and its allocations, audit `payment.recorded` and an
 * in-app notice, all in this transaction.
 */
export async function recordPaymentInTx(
  tx: Transaction,
  caller: AuthzCtx | SystemCaller,
  input: RecordPaymentCommand,
  now: Date,
): Promise<RecordedPayment> {
  // The system (a demo seed) has no member: no permission check, no actor on the rows.
  const system = "system" in caller;
  const ctx = system
    ? {
        orgId: caller.orgId,
        userId: "",
        role: "owner" as const,
        membershipId: "",
        propertyScope: "all" as const,
      }
    : caller;
  const actorId = system ? null : ctx.userId;
  if (!UUID.test(input.residentId)) throw notFound();
  // Lock order: the resident first.
  const [resident] = await tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.id, input.residentId), eq(residents.orgId, ctx.orgId)))
    .for("update");
  if (!resident) throw notFound();
  // A resident of another property of the caller's scope is still the caller's to see only by
  // property: the scope check follows once the property is known.

  const [seen] = await tx
    .select({
      id: payments.id,
      residentId: payments.residentId,
      propertyId: payments.propertyId,
      method: payments.method,
      receiptNumber: payments.receiptNumber,
      amountPaise: payments.amountPaise,
    })
    .from(payments)
    .where(and(eq(payments.orgId, ctx.orgId), eq(payments.idempotencyKey, input.idempotencyKey)));
  if (seen) {
    if (seen.residentId !== resident.id) {
      throw validation("idempotencyKey", "Reload the page and try again.");
    }
    // A retry is answered only for a caller who may see the payment, and only if it is the same
    // kind of payment.
    if (!system)
      authorize(ctx, "payment.record", { orgId: ctx.orgId, propertyId: seen.propertyId });
    if (seen.method !== input.method) {
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    return {
      paymentId: seen.id,
      receiptNumber: seen.receiptNumber ?? "",
      amountPaise: seen.amountPaise,
      existing: true,
    };
  }

  const propertyId =
    input.propertyId ?? (await defaultProperty(tx, ctx.orgId, resident.id))?.propertyId;
  if (!propertyId || !UUID.test(propertyId)) {
    throw validation("residentId", "This resident has no checked-in stay at a property.");
  }
  // NOT_FOUND for a property outside the caller's scope or another organisation's.
  if (!system) authorize(ctx, "payment.record", { orgId: ctx.orgId, propertyId });
  const { rows: propertyRows } = await tx.execute<{ timezone: string }>(
    sql`select timezone from properties where id = ${propertyId} and org_id = ${ctx.orgId}`,
  );
  if (!propertyRows[0]) throw notFound();
  if (
    input.method !== "opening_balance" &&
    !(await hasCheckedInStay(tx, ctx.orgId, resident.id, propertyId))
  ) {
    throw validation("residentId", "This resident has no checked-in stay at this property.");
  }
  if (input.receivedOn > propertyDate(now, propertyRows[0].timezone)) {
    throw validation("receivedOn", "The date can't be in the future.");
  }
  if (input.proofDocumentId) {
    if (!UUID.test(input.proofDocumentId)) throw notFound();
    const { rows } = await tx.execute<{ id: string }>(sql`
      select id from documents
       where id = ${input.proofDocumentId} and org_id = ${ctx.orgId}
         and owner_type = 'payment' and status <> 'pending_upload'`);
    if (!rows[0]) throw notFound();
  }

  const paymentId = randomUUID();
  const settled = await settlePayment(
    tx,
    {
      id: paymentId,
      orgId: ctx.orgId,
      propertyId,
      residentId: resident.id,
      amountPaise: input.amountPaise,
      method: input.method,
      reference: input.reference ?? null,
      providerPaymentId: null,
    },
    {
      invoiceIds: input.invoiceIds,
      strict: true,
      receivedOn: input.receivedOn,
      recordedBy: actorId,
    },
  );
  await tx.insert(payments).values({
    id: paymentId,
    orgId: ctx.orgId,
    propertyId,
    residentId: resident.id,
    method: input.method,
    status: "succeeded",
    amountPaise: input.amountPaise,
    receivedOn: input.receivedOn,
    reference: input.reference ?? null,
    note: input.note ?? null,
    proofDocumentId: input.proofDocumentId ?? null,
    receiptNumber: settled.receiptNumber,
    snapshot: settled.snapshot,
    ledgerTransactionId: settled.ledgerTransactionId,
    recordedBy: actorId,
    idempotencyKey: input.idempotencyKey,
  });
  await insertAllocations(tx, ctx.orgId, paymentId, settled.allocations);
  await recordAudit(tx, {
    orgId: ctx.orgId,
    actor: system ? null : { userId: ctx.userId, role: ctx.role },
    action: "payment.recorded",
    entity: { type: "payment", id: paymentId },
    propertyId,
    after: {
      receiptNumber: settled.receiptNumber,
      residentId: resident.id,
      method: input.method,
      amountPaise: input.amountPaise,
      allocatedPaise: input.amountPaise - settled.creditPaise,
      creditPaise: settled.creditPaise,
    },
  });
  if (input.method !== "opening_balance") {
    await notifyResident(tx, ctx, {
      residentId: resident.id,
      title: `Payment received: ${settled.receiptNumber}`,
      paymentId,
      event: "recorded",
      now,
    });
  }
  return {
    paymentId,
    receiptNumber: settled.receiptNumber,
    amountPaise: input.amountPaise,
    existing: false,
  };
}

/**
 * `recordOfflinePayment` (`payment.record`, AC1 to AC4): staff record cash, a bank transfer or an
 * offline UPI payment for a resident who has or had a checked-in stay in the property. Errors:
 * `VALIDATION_FAILED` (amount, a future date, a missing reference, a note over 500 characters,
 * more than 20 invoices, no stay in the property), `NOT_FOUND` (another organisation's or
 * another property's ids, an invoice that isn't the resident's open one), `FORBIDDEN` (a
 * resident), `ORG_READ_ONLY`. A retry with the same key returns the first payment.
 */
export async function recordOfflinePayment(
  ctx: AuthzCtx,
  rawInput: RecordOfflinePaymentInput,
  deps: BillingDeps = {},
): Promise<RecordedPayment> {
  const input = recordOfflinePaymentSchema.parse(rawInput);
  requireStaff(ctx, "payment.record");
  const now = clockOf(deps).now();
  const database = deps.database ?? db();
  try {
    return await withTenant(ctx, (tx) => recordPaymentInTx(tx, ctx, input, now), database);
  } catch (error) {
    // A concurrent retry with the same key won the insert: return its payment.
    if (uniqueViolation(error) === "payments_org_idempotency_key") {
      const [seen] = await withTenant(
        ctx,
        (tx) =>
          tx
            .select({
              id: payments.id,
              residentId: payments.residentId,
              receiptNumber: payments.receiptNumber,
              amountPaise: payments.amountPaise,
            })
            .from(payments)
            .where(
              and(eq(payments.orgId, ctx.orgId), eq(payments.idempotencyKey, input.idempotencyKey)),
            ),
        database,
      );
      if (seen && seen.residentId === input.residentId) {
        return {
          paymentId: seen.id,
          receiptNumber: seen.receiptNumber ?? "",
          amountPaise: seen.amountPaise,
          existing: true,
        };
      }
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
}
