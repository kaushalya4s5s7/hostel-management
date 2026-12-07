import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { getPaymentProvider } from "../adapters/payments";
import type { PaymentProvider, ProviderSettlementRow } from "../adapters/payments/types";
import { recordAudit } from "../audit/record";
import {
  UUID,
  clockOf,
  dateField,
  notFound,
  validation,
  type BillingDeps,
} from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { payments, residents } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { postTransaction } from "../ledger/post";
import { lockOpenInvoices } from "./allocate";
import { providerIdConflict, succeedOnlinePayment } from "./online";
import { requireReconciler } from "./reconcile-access";

/*
 * Provider settlements (spec F9.2, F9.3, A116): the provider's payout rows are fetched by hand,
 * stored only when they belong to this organisation, matched to online payments (automatically
 * or by an accountant), and their fee posts to the ledger once as a `provider_fee` transaction
 * (`provider_fees` +F, `cash_clearing` -F, no resident). A manual match is also a provider
 * confirmation: it recovers a payment whose webhook was lost.
 */

export const SETTLEMENT_RANGE_MAX_DAYS = 31;

export interface SettlementDeps extends BillingDeps {
  /** For tests: the provider to fetch from (default: the configured one). */
  provider?: PaymentProvider;
}

export const syncProviderSettlementsSchema = z.strictObject({
  from: dateField("the first date"),
  to: dateField("the last date"),
});

export interface SyncedSettlements {
  stored: number;
  matched: number;
  skipped: number;
}

const dayNumber = (date: string) =>
  Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 86_400_000);

/**
 * Posts the fee (fee + tax) of a matched settlement once and records the match on the row. A
 * fee of 0 posts nothing. The caller has checked everything.
 */
export async function matchRow(
  tx: Transaction,
  ctx: { orgId: string; userId: string | null },
  row: { id: string; feePaise: number; taxPaise: number },
  paymentId: string,
  now: Date,
): Promise<void> {
  const fee = row.feePaise + row.taxPaise;
  const transactionId =
    fee > 0
      ? await postTransaction(tx, {
          orgId: ctx.orgId,
          residentId: null,
          type: "provider_fee",
          source: { type: "provider_settlement", id: row.id },
          memo: "Provider fee",
          createdBy: ctx.userId,
          entries: [
            { account: "provider_fees", amountPaise: fee },
            { account: "cash_clearing", amountPaise: -fee },
          ],
        })
      : null;
  await tx.execute(sql`
    update provider_settlements
       set matched_payment_id = ${paymentId}, matched_by = ${ctx.userId}, matched_at = ${now},
           fee_transaction_id = ${transactionId}
     where id = ${row.id} and org_id = ${ctx.orgId} and matched_payment_id is null`);
}

/**
 * `syncProviderSettlements` (`reconciliation.manage`, AC19): fetches the provider's rows for a
 * range of at most 31 days ending no later than today (the provider is called outside any
 * transaction), keeps the rows whose provider payment is one of this organisation's online
 * payments or whose notes name this organisation (other rows belong to other tenants on the
 * shared test account and are only counted as `skipped`), stores them once (a second fetch adds
 * nothing), matches those whose payment succeeded for the same gross and posts each fee. One
 * `provider_settlement.synced` audit row with the counts. Errors `VALIDATION_FAILED`,
 * `PROVIDER_UNAVAILABLE`, `FORBIDDEN`, `ORG_READ_ONLY`.
 */
export async function syncProviderSettlements(
  ctx: AuthzCtx,
  rawInput: z.input<typeof syncProviderSettlementsSchema>,
  deps: SettlementDeps = {},
): Promise<SyncedSettlements> {
  const input = syncProviderSettlementsSchema.parse(rawInput);
  requireReconciler(ctx);
  const now = clockOf(deps).now();
  const today = propertyDate(now, DEFAULT_TIME_ZONE);
  if (input.from > input.to) throw validation("to", "The last date is before the first.");
  if (input.to > today) throw validation("to", "The last date can't be in the future.");
  if (dayNumber(input.to) - dayNumber(input.from) + 1 > SETTLEMENT_RANGE_MAX_DAYS) {
    throw validation("to", `Pick at most ${SETTLEMENT_RANGE_MAX_DAYS} days.`);
  }
  const database = deps.database ?? db();
  const provider =
    deps.provider ??
    getPaymentProvider({
      settleable: (range) =>
        withTenant(
          ctx,
          async (tx) => {
            const { rows } = await tx.execute<{
              provider_payment_id: string;
              amount: string;
              on: string;
            }>(sql`
              select provider_payment_id, amount_paise::text as amount, received_on::text as on
                from payments
               where org_id = ${ctx.orgId} and provider = 'simulated' and status in ('succeeded', 'reversed')
                 and provider_payment_id is not null
                 and received_on between (${range.from}::date - 2) and (${range.to}::date)`);
            return rows.map((row) => ({
              orgId: ctx.orgId,
              providerPaymentId: row.provider_payment_id,
              amountPaise: Number(row.amount),
              succeededOn: row.on,
            }));
          },
          database,
        ),
    });

  let fetched: ProviderSettlementRow[];
  try {
    fetched = await provider.fetchSettlements({ from: input.from, to: input.to });
  } catch {
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "The payment provider is unavailable. Try fetching again later.",
    );
  }

  return withTenant(
    ctx,
    async (tx) => {
      const ids = [...new Set(fetched.map((row) => row.providerPaymentId))];
      const { rows: ours } = ids.length
        ? await tx.execute<{
            id: string;
            property_id: string;
            provider_payment_id: string;
            status: string;
            amount: string;
          }>(sql`
            select id, property_id, provider_payment_id, status, amount_paise::text as amount from payments
             where org_id = ${ctx.orgId} and method = 'online'
               and ${inList(sql`provider_payment_id`, ids)}`)
        : { rows: [] };
      const byProviderId = new Map(ours.map((p) => [p.provider_payment_id, p]));

      let stored = 0;
      let matched = 0;
      let skipped = 0;
      for (const row of fetched) {
        const payment = byProviderId.get(row.providerPaymentId);
        const notesOrg = row.notesOrgId === ctx.orgId;
        if (!payment && !notesOrg) {
          skipped += 1;
          continue;
        }
        const { rows: inserted } = await tx.execute<{ id: string }>(sql`
          insert into provider_settlements (org_id, provider, settlement_ref, provider_payment_id,
            gross_paise, fee_paise, tax_paise, net_paise, settled_on, notes_org)
          values (${ctx.orgId}, ${provider.name}, ${row.settlementRef}, ${row.providerPaymentId},
            ${row.grossPaise}, ${row.feePaise}, ${row.taxPaise}, ${row.netPaise},
            ${row.settledOn}, ${notesOrg})
          on conflict (org_id, provider, settlement_ref, provider_payment_id) do nothing
          returning id`);
        if (inserted[0]) stored += 1;
        const [target] = await tx
          .execute<{ id: string }>(
            sql`
          select id from provider_settlements
           where org_id = ${ctx.orgId} and provider = ${provider.name}
             and settlement_ref = ${row.settlementRef}
             and provider_payment_id = ${row.providerPaymentId}
             and matched_payment_id is null`,
          )
          .then((r) => r.rows);
        if (
          target &&
          payment &&
          (ctx.propertyScope === "all" || ctx.propertyScope.includes(payment.property_id)) &&
          payment.status === "succeeded" &&
          Number(payment.amount) === row.grossPaise
        ) {
          // One settlement row per payment: a payment already matched stays as it is.
          const { rows: taken } = await tx.execute<{ id: string }>(
            sql`select id from provider_settlements where matched_payment_id = ${payment.id}`,
          );
          if (taken.length === 0) {
            await matchRow(
              tx,
              ctx,
              { id: target.id, feePaise: row.feePaise, taxPaise: row.taxPaise },
              payment.id,
              now,
            );
            matched += 1;
          }
        }
      }
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "provider_settlement.synced",
        entity: { type: "organization", id: ctx.orgId },
        after: {
          from: input.from,
          to: input.to,
          provider: provider.name,
          stored,
          matched,
          skipped,
        },
      });
      return { stored, matched, skipped };
    },
    database,
  );
}

export const matchProviderSettlementSchema = z.strictObject({
  settlementId: z.string().max(64),
  paymentId: z.string().max(64),
});

export interface MatchedSettlement {
  settlementId: string;
  paymentId: string;
  /** The payment was `pending` or `failed` and the settlement confirmed it. */
  recovered: boolean;
}

/**
 * `matchProviderSettlement` (`reconciliation.manage`, AC20): links an unmatched settlement row to
 * an online payment of the organisation. The gross must equal the payment's amount
 * (`SETTLEMENT_AMOUNT_MISMATCH`); a row or payment already matched is `ALREADY_MATCHED`; an
 * offline payment is `INVALID_TRANSITION`. A `pending` or `failed` payment becomes `succeeded`
 * (the settlement is the provider's confirmation: a lost webhook is recovered). The fee posts as
 * a `provider_fee` transaction. Audited `provider_settlement.matched`.
 */
export async function matchProviderSettlement(
  ctx: AuthzCtx,
  rawInput: z.input<typeof matchProviderSettlementSchema>,
  deps: BillingDeps = {},
): Promise<MatchedSettlement> {
  const input = matchProviderSettlementSchema.parse(rawInput);
  requireReconciler(ctx);
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      if (!UUID.test(input.settlementId) || !UUID.test(input.paymentId)) throw notFound();
      const [seenPayment] = await tx
        .select({
          id: payments.id,
          propertyId: payments.propertyId,
          residentId: payments.residentId,
        })
        .from(payments)
        .where(and(eq(payments.id, input.paymentId), eq(payments.orgId, ctx.orgId)));
      if (!seenPayment) throw notFound();
      authorize(ctx, "reconciliation.manage", {
        orgId: ctx.orgId,
        propertyId: seenPayment.propertyId,
      });
      // Lock order: the resident, the invoices, the payment, then the settlement row.
      await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.id, seenPayment.residentId), eq(residents.orgId, ctx.orgId)))
        .for("update");
      await lockOpenInvoices(tx, ctx.orgId, seenPayment.residentId, seenPayment.propertyId);
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, seenPayment.id))
        .for("update");
      const { rows } = await tx.execute<{
        id: string;
        gross: string;
        fee: string;
        tax: string;
        provider_payment_id: string;
        matched_payment_id: string | null;
      }>(sql`
        select id, gross_paise::text as gross, fee_paise::text as fee, tax_paise::text as tax,
               provider_payment_id, matched_payment_id
          from provider_settlements where id = ${input.settlementId} and org_id = ${ctx.orgId}
         for update`);
      const row = rows[0];
      if (!row || !payment) throw notFound();
      if (row.matched_payment_id) {
        throw new AppError("ALREADY_MATCHED", "This settlement is already matched.");
      }
      if (payment.method !== "online" || payment.status === "reversed") {
        throw new AppError(
          "INVALID_TRANSITION",
          "Only an online payment that hasn't been reversed can be matched to a settlement.",
        );
      }
      const { rows: taken } = await tx.execute<{ id: string }>(
        sql`select id from provider_settlements where matched_payment_id = ${payment.id}`,
      );
      if (taken.length > 0) {
        throw new AppError("ALREADY_MATCHED", "This payment is already matched.");
      }
      const idConflict = await providerIdConflict(tx, payment, row.provider_payment_id);
      if (idConflict) throw new AppError("CONFLICT", idConflict);
      if (Number(row.gross) !== payment.amountPaise) {
        throw new AppError(
          "SETTLEMENT_AMOUNT_MISMATCH",
          "The settlement's amount differs from the payment's.",
          { settlementId: ["The settlement's amount differs from the payment's."] },
        );
      }
      const recovered = payment.status !== "succeeded";
      if (recovered) {
        await succeedOnlinePayment(tx, payment, {
          providerPaymentId: row.provider_payment_id,
          correlationId: row.id,
          now,
        });
      }
      await matchRow(
        tx,
        ctx,
        { id: row.id, feePaise: Number(row.fee), taxPaise: Number(row.tax) },
        payment.id,
        now,
      );
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "provider_settlement.matched",
        entity: { type: "provider_settlement", id: row.id },
        propertyId: payment.propertyId,
        after: { paymentId: payment.id, recovered, feePaise: Number(row.fee) + Number(row.tax) },
      });
      return { settlementId: row.id, paymentId: payment.id, recovered };
    },
    deps.database ?? db(),
  );
}
