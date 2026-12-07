import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { getPaymentProvider } from "../adapters/payments";
import type { PaymentProvider, ProviderEvent } from "../adapters/payments/types";
import { recordAudit } from "../audit/record";
import {
  UUID,
  clockOf,
  idempotencyKeyField,
  notFound,
  validation,
  type BillingDeps,
} from "../billing/common";
import { db, type Database } from "../db/client";
import { payments, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { enqueue } from "../jobs/queue";
import type { JobHandler } from "../jobs/registry";
import { uniqueViolation } from "../inventory/common";
import { logger } from "../logger";
import { insertAllocations, listOpenInvoices, lockOpenInvoices } from "./allocate";
import { notifyResident } from "./record";
import { reversePaymentInTx } from "./reverse";
import { settlePayment } from "./settle";

/*
 * Online payments (spec F8.1, F8.3, ADR-025). A resident starts one (pending), the provider's
 * hosted checkout takes the money, and only a verified provider event (or a matched settlement,
 * ticket 05) makes it succeed. The provider is never called inside a database transaction.
 */

export const PAYMENT_EXPIRE_JOB = "payments.expire_online";
const EXPIRE_GRACE_MS = 5 * 60 * 1000;
export const MIN_ONLINE_PAISE = 100;

export interface PaymentsDeps extends BillingDeps {
  /** For tests: the provider to call (default: the configured one). */
  provider?: PaymentProvider;
  limits?: BillingDeps["limits"] & { ONLINE_PAYMENT_EXPIRY_MINUTES?: number };
  baseUrl?: string;
}

export const startOnlinePaymentSchema = z.strictObject({
  invoiceIds: z.array(z.string().max(64)).min(1).max(20, "Pick at most 20 invoices.").optional(),
  amountPaise: z.number({ error: "Enter the amount." }).int("Enter whole paise.").optional(),
  idempotencyKey: idempotencyKeyField,
});

export interface StartedOnlinePayment {
  paymentId: string;
  checkoutUrl: string;
  /** A retry with the same key returns the first payment. */
  existing: boolean;
}

/** The resident record of the signed-in account; staff (and anyone else) are `FORBIDDEN`. */
async function ownResident(tx: Transaction, ctx: AuthzCtx): Promise<string> {
  if (authorize(ctx, "payment.record") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const [row] = await tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)))
    .for("update");
  if (!row) throw notFound();
  return row.id;
}

/**
 * `startOnlinePayment` (`payment.record` ◐, F8.1, AC12): the resident pays some or all of their
 * open invoices in one property through the provider's hosted checkout. Transaction 1 writes a
 * `pending` payment (a retry key returns it; another live one is superseded), enqueues the expiry
 * job and audits `payment.started`; the provider is called outside any transaction; transaction 2
 * stores the checkout. A provider failure fails the payment (`PROVIDER_UNAVAILABLE`). Errors:
 * `NOTHING_DUE`, `VALIDATION_FAILED` (below ₹1 or above what is due), `FORBIDDEN` (staff),
 * `NOT_FOUND`, `ORG_READ_ONLY`.
 */
export async function startOnlinePayment(
  ctx: AuthzCtx,
  rawInput: z.input<typeof startOnlinePaymentSchema>,
  deps: PaymentsDeps = {},
): Promise<StartedOnlinePayment> {
  const input = startOnlinePaymentSchema.parse(rawInput);
  if (authorize(ctx, "payment.record") !== "own") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  const now = clockOf(deps).now();
  const database = deps.database ?? db();
  const provider = deps.provider ?? getPaymentProvider();
  const expiryMinutes =
    deps.limits?.ONLINE_PAYMENT_EXPIRY_MINUTES ?? env().ONLINE_PAYMENT_EXPIRY_MINUTES;
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60_000);

  let started: { paymentId: string; propertyId: string; amountPaise: number } | null = null;
  try {
    const first = await withTenant(
      ctx,
      async (tx) => {
        const residentId = await ownResident(tx, ctx);
        const [seen] = await tx
          .select()
          .from(payments)
          .where(
            and(eq(payments.orgId, ctx.orgId), eq(payments.idempotencyKey, input.idempotencyKey)),
          );
        if (seen) {
          if (seen.residentId !== residentId || seen.method !== "online") {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return { existing: seen };
        }

        // The selection: the given open invoices, else every open invoice of one property.
        const { rows: places } = await tx.execute<{ property_id: string }>(sql`
          select distinct property_id from invoices
           where org_id = ${ctx.orgId} and resident_id = ${residentId}
             and kind in ('cycle', 'adhoc', 'deposit') and status <> 'void'`);
        const open: { id: string; duePaise: number; propertyId: string; dueDate: string }[] = [];
        for (const place of places) {
          for (const invoice of await listOpenInvoices(
            tx,
            ctx.orgId,
            residentId,
            place.property_id,
          )) {
            open.push({ ...invoice, propertyId: place.property_id });
          }
        }
        let chosen = open;
        if (input.invoiceIds) {
          chosen = [];
          const { rows: ownRows } = await tx.execute<{ id: string }>(sql`
            select id from invoices
             where org_id = ${ctx.orgId} and resident_id = ${residentId}`);
          const own = new Set(ownRows.map((row) => row.id));
          for (const id of input.invoiceIds) {
            // Someone else's, another organisation's or unknown: NOT_FOUND.
            if (!UUID.test(id) || !own.has(id)) throw notFound();
            const invoice = open.find((candidate) => candidate.id === id);
            if (!invoice) {
              // The resident's own, but void or already paid.
              throw new AppError("NOTHING_DUE", "That invoice has nothing due.");
            }
            chosen.push(invoice);
          }
          if (new Set(chosen.map((i) => i.propertyId)).size > 1) {
            throw validation("invoiceIds", "Pick invoices of one property.");
          }
        } else if (open.length > 0) {
          const propertyId = [...open].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]!
            .propertyId;
          chosen = open.filter((invoice) => invoice.propertyId === propertyId);
        }
        const due = chosen.reduce((sum, invoice) => sum + invoice.duePaise, 0);
        if (chosen.length === 0 || due <= 0) {
          throw new AppError("NOTHING_DUE", "You have nothing due to pay online.");
        }
        const amountPaise = input.amountPaise ?? due;
        if (amountPaise < MIN_ONLINE_PAISE) {
          throw validation("amountPaise", "The amount must be at least ₹1.");
        }
        if (amountPaise > due) {
          throw validation("amountPaise", "That is more than what is due.");
        }

        // One live online payment per resident (A113): a new key supersedes the old one.
        const { rows: superseded } = await tx.execute<{ id: string; property_id: string }>(sql`
          update payments set status = 'failed', failure_code = 'SUPERSEDED'
           where org_id = ${ctx.orgId} and resident_id = ${residentId}
             and method = 'online' and status = 'pending'
          returning id, property_id`);
        for (const old of superseded) {
          await recordAudit(tx, {
            orgId: ctx.orgId,
            actor: { userId: ctx.userId, role: ctx.role },
            action: "payment.failed",
            entity: { type: "payment", id: old.id },
            propertyId: old.property_id,
            after: { failureCode: "SUPERSEDED" },
          });
        }

        const paymentId = randomUUID();
        const propertyId = chosen[0]!.propertyId;
        await tx.insert(payments).values({
          id: paymentId,
          orgId: ctx.orgId,
          propertyId,
          residentId,
          method: "online",
          provider: provider.name,
          status: "pending",
          amountPaise,
          requestedInvoiceIds: chosen.map((invoice) => invoice.id),
          expiresAt,
          idempotencyKey: input.idempotencyKey,
        });
        await enqueue(tx, {
          orgId: ctx.orgId,
          type: PAYMENT_EXPIRE_JOB,
          payload: { paymentId },
          dedupKey: `payment_expire:${paymentId}`,
          runAfter: new Date(expiresAt.getTime() + EXPIRE_GRACE_MS),
          maxAttempts: deps.limits?.JOB_MAX_ATTEMPTS,
        });
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "payment.started",
          entity: { type: "payment", id: paymentId },
          propertyId,
          after: { amountPaise, provider: provider.name, invoices: chosen.length },
        });
        return { started: { paymentId, propertyId, amountPaise } };
      },
      database,
    );
    if ("existing" in first && first.existing) {
      const seen = first.existing;
      if (seen.checkoutUrl) {
        return { paymentId: seen.id, checkoutUrl: seen.checkoutUrl, existing: true };
      }
      if (seen.status !== "pending") {
        throw new AppError("PROVIDER_UNAVAILABLE", "The payment provider is unavailable.");
      }
      // The first call never stored its checkout: carry on from the pending row.
      started = { paymentId: seen.id, propertyId: seen.propertyId, amountPaise: seen.amountPaise };
    } else if ("started" in first) {
      started = first.started;
    }
  } catch (error) {
    if (uniqueViolation(error) === "payments_org_idempotency_key") {
      throw new AppError("CONFLICT", "That request was already used. Reload and try again.");
    }
    throw error;
  }
  if (!started) throw new Error("startOnlinePayment: no payment");

  // The provider is called with no transaction open.
  const baseUrl = deps.baseUrl ?? env().BETTER_AUTH_URL ?? "http://localhost:3000";
  let checkout;
  try {
    checkout = await provider.createCheckout({
      orgId: ctx.orgId,
      paymentId: started.paymentId,
      amountPaise: started.amountPaise,
      description: "Hostel dues",
      returnUrl: `${baseUrl}/portal/payments/${started.paymentId}`,
      expiresAt,
    });
  } catch {
    await withTenant(
      ctx,
      async (tx) => {
        await tx.execute(sql`
          update payments set status = 'failed', failure_code = 'PROVIDER_UNAVAILABLE'
           where id = ${started.paymentId} and org_id = ${ctx.orgId} and status = 'pending'`);
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "payment.failed",
          entity: { type: "payment", id: started.paymentId },
          propertyId: started.propertyId,
          after: { failureCode: "PROVIDER_UNAVAILABLE" },
        });
      },
      database,
    );
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "The payment provider is unavailable. You can still pay your hostel directly.",
    );
  }
  await withTenant(
    ctx,
    (tx) =>
      tx
        .update(payments)
        .set({ providerOrderId: checkout.providerOrderId, checkoutUrl: checkout.checkoutUrl })
        .where(and(eq(payments.id, started.paymentId), eq(payments.orgId, ctx.orgId))),
    database,
  );
  return { paymentId: started.paymentId, checkoutUrl: checkout.checkoutUrl, existing: false };
}

type Outcome = { outcome: "applied" | "no_change" } | { outcome: "error"; errorCode: string };

/**
 * Why a provider payment id can't confirm this payment, or null: it differs from the id the
 * payment already carries, or another payment (of the organisation, under RLS; the unique index
 * covers the rest) holds it.
 */
export async function providerIdConflict(
  tx: Transaction,
  payment: typeof payments.$inferSelect,
  providerPaymentId: string | null,
): Promise<string | null> {
  if (!providerPaymentId) return null;
  if (payment.providerPaymentId && payment.providerPaymentId !== providerPaymentId) {
    return "That provider payment is not this payment's.";
  }
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from payments
     where provider = ${payment.provider} and provider_payment_id = ${providerPaymentId}
       and id <> ${payment.id}`);
  return rows.length > 0 ? "That provider payment already belongs to another payment." : null;
}

/**
 * Makes a pending or failed payment succeed (spec "State machine"): the requested invoices first,
 * then the oldest due; receipt, ledger, audit `payment.succeeded` as the system, a resident
 * notice. `confirmedBy` names what confirmed it (an event id or a settlement id) as the audit's
 * correlation id. The caller holds the resident's lock and the payment's.
 */
export async function succeedOnlinePayment(
  tx: Transaction,
  payment: typeof payments.$inferSelect,
  confirmation: { providerPaymentId: string | null; correlationId: string; now: Date },
): Promise<void> {
  const { rows } = await tx.execute<{ timezone: string }>(
    sql`select timezone from properties where id = ${payment.propertyId} and org_id = ${payment.orgId}`,
  );
  const receivedOn = propertyDate(confirmation.now, rows[0]!.timezone);
  // One provider payment can never yield two receipts: its id may be on this payment only.
  const conflict = await providerIdConflict(tx, payment, confirmation.providerPaymentId);
  if (conflict) throw new AppError("CONFLICT", conflict);
  const canStoreProviderPaymentId = !payment.providerPaymentId && !!confirmation.providerPaymentId;
  const settled = await settlePayment(
    tx,
    {
      id: payment.id,
      orgId: payment.orgId,
      propertyId: payment.propertyId,
      residentId: payment.residentId,
      amountPaise: payment.amountPaise,
      method: payment.method,
      reference: payment.reference,
      providerPaymentId: confirmation.providerPaymentId ?? payment.providerPaymentId,
    },
    {
      invoiceIds: payment.requestedInvoiceIds ?? [],
      strict: false,
      receivedOn,
      recordedBy: null,
    },
  );
  await tx
    .update(payments)
    .set({
      status: "succeeded",
      receiptNumber: settled.receiptNumber,
      snapshot: settled.snapshot,
      ledgerTransactionId: settled.ledgerTransactionId,
      receivedOn: payment.receivedOn ?? receivedOn,
      ...(canStoreProviderPaymentId ? { providerPaymentId: confirmation.providerPaymentId } : {}),
    })
    .where(eq(payments.id, payment.id));
  await insertAllocations(tx, payment.orgId, payment.id, settled.allocations);
  await recordAudit(tx, {
    orgId: payment.orgId,
    actor: null,
    action: "payment.succeeded",
    entity: { type: "payment", id: payment.id },
    propertyId: payment.propertyId,
    before: { status: payment.status },
    after: {
      receiptNumber: settled.receiptNumber,
      amountPaise: payment.amountPaise,
      creditPaise: settled.creditPaise,
    },
    requestId: confirmation.correlationId,
  });
  await notifyResident(
    tx,
    { orgId: payment.orgId, userId: "" },
    {
      residentId: payment.residentId,
      title: `Payment received: ${settled.receiptNumber}`,
      paymentId: payment.id,
      event: "succeeded",
      now: confirmation.now,
    },
  );
}

/**
 * The state machine of a payment under a verified provider event (spec F8.3): what each event does
 * to the locked payment. Returns the outcome the event row records.
 */
export async function applyProviderEvent(
  tx: Transaction,
  payment: typeof payments.$inferSelect,
  event: ProviderEvent,
  now: Date,
): Promise<Outcome> {
  if (event.kind === "succeeded") {
    if (payment.status === "succeeded" || payment.status === "reversed") {
      return { outcome: "no_change" };
    }
    if (event.amountPaise !== payment.amountPaise) {
      return { outcome: "error", errorCode: "AMOUNT_MISMATCH" };
    }
    if (await providerIdConflict(tx, payment, event.providerPaymentId)) {
      return { outcome: "error", errorCode: "PROVIDER_PAYMENT_CONFLICT" };
    }
    await succeedOnlinePayment(tx, payment, {
      providerPaymentId: event.providerPaymentId,
      correlationId: event.eventId,
      now,
    });
    return { outcome: "applied" };
  }
  if (event.kind === "failed") {
    if (payment.status !== "pending") return { outcome: "no_change" };
    await tx
      .update(payments)
      .set({ status: "failed", failureCode: event.reasonCode ?? "PROVIDER_FAILED" })
      .where(eq(payments.id, payment.id));
    await recordAudit(tx, {
      orgId: payment.orgId,
      actor: null,
      action: "payment.failed",
      entity: { type: "payment", id: payment.id },
      propertyId: payment.propertyId,
      after: { failureCode: event.reasonCode ?? "PROVIDER_FAILED" },
      requestId: event.eventId,
    });
    return { outcome: "applied" };
  }
  if (event.kind === "reversed") {
    if (payment.status !== "succeeded") return { outcome: "no_change" };
    await lockOpenInvoices(tx, payment.orgId, payment.residentId, payment.propertyId);
    await reversePaymentInTx(
      tx,
      payment,
      { userId: null, role: null },
      "Reversed by the payment provider",
      now,
      { audit: { requestId: event.eventId } },
    );
    return { outcome: "applied" };
  }
  return { outcome: "no_change" };
}

export const WEBHOOK_MAX_BYTES = 64 * 1024;

export interface WebhookResult {
  httpStatus: 200 | 400 | 401;
  status?: "applied" | "no_change" | "duplicate" | "ignored";
}

/**
 * The webhook handler (spec "Webhook route", AC13 to AC15): size limit, signature on the raw
 * bytes, parse, then (only from the verified event's notes) the organisation and payment. An
 * unknown or purged organisation, or a payment that isn't the organisation's, is `ignored` and
 * stored nowhere. Otherwise, inside that organisation's `withTenant`: the resident and the
 * payment are locked (in that order), the state machine applied and the event stored with its
 * outcome (a duplicate stores nothing). It never calls the provider, and it logs the provider,
 * event id, organisation, payment, outcome and request id, never the body.
 */
export async function handleWebhook(
  rawBody: Uint8Array,
  headers: Headers,
  options: {
    provider?: PaymentProvider;
    database?: Database;
    clock?: BillingDeps["clock"];
    clientIp?: string | null;
    requestId?: string | null;
    /** For tests: where the outcome lines go (default: the app's logger). */
    log?: Pick<ReturnType<typeof logger>, "info" | "warn">;
  } = {},
): Promise<WebhookResult> {
  const provider = options.provider ?? getPaymentProvider();
  const log = options.log ?? logger();
  if (rawBody.byteLength > WEBHOOK_MAX_BYTES) return { httpStatus: 400 };
  if (!provider.verifyWebhook(rawBody, headers)) {
    log.warn(
      { provider: provider.name, clientIp: options.clientIp ?? null, requestId: options.requestId },
      "payment webhook refused: bad signature",
    );
    return { httpStatus: 401 };
  }
  let event: ProviderEvent;
  try {
    event = provider.parseEvent(rawBody, headers);
  } catch {
    return { httpStatus: 400 };
  }
  const ignored = (reason: string): WebhookResult => {
    log.info(
      { provider: provider.name, eventId: event.eventId, outcome: "ignored", reason },
      "payment webhook ignored",
    );
    return { httpStatus: 200, status: "ignored" };
  };
  if (event.kind === "ignored" || !event.orgId || !event.paymentId) return ignored("event");
  if (!UUID.test(event.orgId) || !UUID.test(event.paymentId)) return ignored("ids");

  const database = options.database ?? db();
  const orgId = event.orgId;
  const known = await database.execute<{ id: string }>(
    sql`select id from organizations where id = ${orgId}`,
  );
  if (known.rows.length === 0) return ignored("organisation");
  const now = (options.clock ?? { now: () => new Date() }).now();
  const bodySha = createHash("sha256").update(rawBody).digest("hex");

  const result = await withTenant(
    { orgId },
    async (tx): Promise<WebhookResult["status"]> => {
      const { rows: purged } = await tx.execute<{ purged_at: string | null }>(
        sql`select purged_at from subscriptions where org_id = ${orgId}`,
      );
      if (purged[0]?.purged_at) return "ignored";
      const [seen] = await tx
        .select({ id: payments.id, residentId: payments.residentId })
        .from(payments)
        .where(and(eq(payments.id, event.paymentId!), eq(payments.orgId, orgId)));
      if (!seen) return "ignored";
      const { rows: dup } = await tx.execute<{ id: string }>(sql`
        select id from payment_events
         where org_id = ${orgId} and provider = ${provider.name} and event_id = ${event.eventId}`);
      if (dup.length > 0) return "duplicate";

      // Lock order: the resident, then the payment.
      await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, orgId)))
        .for("update");
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, seen.id))
        .for("update");
      if (!payment || payment.method !== "online") return "ignored";
      const outcome = await applyProviderEvent(tx, payment, event, now);
      const inserted = await tx.execute(sql`
        insert into payment_events (org_id, provider, event_id, kind, payment_id,
          provider_payment_id, amount_paise, body_sha256, outcome, error_code)
        values (${orgId}, ${provider.name}, ${event.eventId}, ${event.kind}, ${payment.id},
          ${event.providerPaymentId}, ${event.amountPaise}, ${bodySha}, ${outcome.outcome},
          ${outcome.outcome === "error" ? outcome.errorCode : null})
        on conflict (org_id, provider, event_id) do nothing`);
      if ((inserted.rowCount ?? 0) === 0) return "duplicate";
      if (outcome.outcome === "error") return "no_change";
      return outcome.outcome;
    },
    database,
  );
  log.info(
    {
      provider: provider.name,
      eventId: event.eventId,
      orgId,
      paymentId: event.paymentId,
      outcome: result,
      requestId: options.requestId,
    },
    "payment webhook handled",
  );
  return { httpStatus: 200, status: result };
}

/**
 * The expiry job (`payments.expire_online`, A113): a payment still `pending` when it runs
 * (`expires_at` + 5 minutes) becomes `failed` (`EXPIRED`), audited `payment.failed` as the
 * system; any other state is left alone. It runs whatever the organisation's subscription says.
 */
export const handleExpireOnline: JobHandler = async (tx, job, context) => {
  const paymentId = String(job.payload.paymentId ?? "");
  const [seen] = await tx
    .select({ id: payments.id, residentId: payments.residentId })
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.orgId, job.orgId)));
  if (!seen) return { done: true };
  await tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, job.orgId)))
    .for("update");
  const [payment] = await tx.select().from(payments).where(eq(payments.id, seen.id)).for("update");
  if (!payment || payment.status !== "pending") return { done: true };
  const now = context.clock.now();
  if (payment.expiresAt && now.getTime() < payment.expiresAt.getTime() + EXPIRE_GRACE_MS) {
    return { done: false, runAfter: new Date(payment.expiresAt.getTime() + EXPIRE_GRACE_MS) };
  }
  await tx
    .update(payments)
    .set({ status: "failed", failureCode: "EXPIRED" })
    .where(eq(payments.id, payment.id));
  await recordAudit(tx, {
    orgId: job.orgId,
    actor: null,
    action: "payment.failed",
    entity: { type: "payment", id: payment.id },
    propertyId: payment.propertyId,
    after: { failureCode: "EXPIRED" },
    requestId: job.id,
  });
  return { done: true };
};
