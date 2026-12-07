import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { clockOf, pageSizeOf, type BillingDeps } from "../billing/common";
import { db } from "../db/client";
import { inList } from "../db/in-list";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";

/*
 * The reconciliation page's seven kinds of unmatched money (spec F9.2, F9.3, A117). Each kind is
 * one scoped query, and its count is the same query counted, so a tile always equals its list.
 * Reads are `ledger.view` staff inside the caller's property scope; the stored settlements that
 * name no payment have no property, so only an all-properties caller sees them.
 */

export const RECONCILIATION_KINDS = [
  "unsettled",
  "unmatched_settlements",
  "net_mismatch",
  "event_errors",
  "claims",
  "advance_credit",
  "duplicates",
] as const;
export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

export const RECONCILIATION_LABELS: Record<ReconciliationKind, { title: string; hint: string }> = {
  unsettled: {
    title: "Online payments not settled",
    hint: "Succeeded online payments with no settlement from the provider after the expected days.",
  },
  unmatched_settlements: {
    title: "Settlements with no payment",
    hint: "Provider settlement rows that are not matched to a payment of yours.",
  },
  net_mismatch: {
    title: "Settlements where the net doesn't add up",
    hint: "Matched settlements whose net is not the gross minus the fee and tax.",
  },
  event_errors: {
    title: "Provider events with an error",
    hint: "Confirmations that were refused, such as an amount that differs from the payment.",
  },
  claims: {
    title: "Payment claims to review",
    hint: "Payments residents reported with a proof, waiting for a decision.",
  },
  advance_credit: {
    title: "Advance credit",
    hint: "Money received beyond the invoices, per resident and property.",
  },
  duplicates: {
    title: "Possible duplicate payments",
    hint: "Two received offline payments with the same method and reference.",
  },
};

export interface ReconciliationRow {
  key: string;
  paymentId: string | null;
  settlementId: string | null;
  residentName: string | null;
  propertyName: string | null;
  amountPaise: number;
  on: string | null;
  detail: string;
  proofDocumentId: string | null;
}

/** The scope of a payment-level kind: a property in the caller's scope. */
function propertyScope(ctx: AuthzCtx, column: SQL): SQL {
  return ctx.propertyScope === "all" ? sql`true` : inList(sql`${column}::text`, ctx.propertyScope);
}

/**
 * The query of one kind: columns `key, payment_id, settlement_id, resident_name, property_name,
 * amount, on_date, detail, proof_document_id`, already scoped.
 */
function baseOf(kind: ReconciliationKind, ctx: AuthzCtx, now: Date, expectedDays: number): SQL {
  const org = ctx.orgId;
  switch (kind) {
    case "unsettled":
      return sql`
        select p.id::text as key, p.id as payment_id, null::uuid as settlement_id,
               r.full_name as resident_name, pr.name as property_name, p.amount_paise as amount,
               lt.created_at::date::text as on_date, 'Succeeded, no settlement yet' as detail,
               null::uuid as proof_document_id, lt.created_at as sort_at
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
          join ledger_transactions lt on lt.id = p.ledger_transaction_id and lt.org_id = p.org_id
         where p.org_id = ${org} and p.method = 'online' and p.status = 'succeeded'
           and lt.created_at < ${now}::timestamptz - make_interval(days => ${expectedDays})
           and not exists (select 1 from provider_settlements s
                            where s.org_id = p.org_id and s.matched_payment_id = p.id)
           and ${propertyScope(ctx, sql`p.property_id`)}`;
    case "unmatched_settlements":
      return ctx.propertyScope === "all"
        ? sql`
        select s.id::text as key, null::uuid as payment_id, s.id as settlement_id,
               null::text as resident_name, null::text as property_name, s.gross_paise as amount,
               s.settled_on::text as on_date,
               s.settlement_ref || ', provider payment ' || s.provider_payment_id as detail,
               null::uuid as proof_document_id, s.created_at as sort_at
          from provider_settlements s
         where s.org_id = ${org} and s.matched_payment_id is null`
        : sql`
        select null::text as key, null::uuid as payment_id, null::uuid as settlement_id,
               null::text as resident_name, null::text as property_name, 0::bigint as amount,
               null::text as on_date, null::text as detail, null::uuid as proof_document_id,
               null::timestamptz as sort_at
         where false`;
    case "net_mismatch":
      return sql`
        select s.id::text as key, p.id as payment_id, s.id as settlement_id,
               r.full_name as resident_name, pr.name as property_name, s.gross_paise as amount,
               s.settled_on::text as on_date,
               'Net ' || s.net_paise || ' paise, expected ' || (s.gross_paise - s.fee_paise - s.tax_paise) as detail,
               null::uuid as proof_document_id, s.created_at as sort_at
          from provider_settlements s
          join payments p on p.id = s.matched_payment_id and p.org_id = s.org_id
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where s.org_id = ${org}
           and s.net_paise <> s.gross_paise - s.fee_paise - s.tax_paise
           and ${propertyScope(ctx, sql`p.property_id`)}`;
    case "event_errors":
      return sql`
        select e.id::text as key, p.id as payment_id, null::uuid as settlement_id,
               r.full_name as resident_name, pr.name as property_name,
               coalesce(e.amount_paise, p.amount_paise) as amount,
               e.received_at::date::text as on_date, e.error_code as detail,
               null::uuid as proof_document_id, e.received_at as sort_at
          from payment_events e
          join payments p on p.id = e.payment_id and p.org_id = e.org_id
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where e.org_id = ${org} and e.outcome = 'error'
           and ${propertyScope(ctx, sql`p.property_id`)}`;
    case "claims":
      return sql`
        select p.id::text as key, p.id as payment_id, null::uuid as settlement_id,
               r.full_name as resident_name, pr.name as property_name, p.amount_paise as amount,
               p.received_on::text as on_date,
               p.method || coalesce(', ' || p.reference, '') as detail,
               p.proof_document_id, p.created_at as sort_at
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where p.org_id = ${org} and p.proof_status = 'pending' and p.status = 'pending'
           and ${propertyScope(ctx, sql`p.property_id`)}`;
    case "advance_credit":
      return sql`
        select (p.resident_id::text || ':' || p.property_id::text) as key, null::uuid as payment_id,
               null::uuid as settlement_id, r.full_name as resident_name,
               pr.name as property_name,
               sum(p.amount_paise - coalesce(a.allocated, 0)) as amount,
               null::text as on_date, 'Advance credit' as detail, null::uuid as proof_document_id,
               max(p.created_at) as sort_at
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
          left join (select payment_id, sum(amount_paise) as allocated from payment_allocations
                      where org_id = ${org} and released_at is null group by payment_id) a
                 on a.payment_id = p.id
         where p.org_id = ${org} and p.status = 'succeeded'
           and p.amount_paise > coalesce(a.allocated, 0)
           and ${propertyScope(ctx, sql`p.property_id`)}
         group by p.resident_id, p.property_id, r.full_name, pr.name`;
    case "duplicates":
      return sql`
        select p.id::text as key, p.id as payment_id, null::uuid as settlement_id,
               r.full_name as resident_name, pr.name as property_name, p.amount_paise as amount,
               p.received_on::text as on_date,
               p.method || ' ' || p.reference || ' (same as another payment)' as detail,
               null::uuid as proof_document_id, p.created_at as sort_at
          from payments p
          join residents r on r.id = p.resident_id and r.org_id = p.org_id
          join properties pr on pr.id = p.property_id and pr.org_id = p.org_id
         where p.org_id = ${org} and p.status = 'succeeded'
           and p.method in ('cash', 'bank_transfer', 'upi_offline') and p.reference is not null
           and ${propertyScope(ctx, sql`p.property_id`)}
           and exists (select 1 from payments q
                        where q.org_id = p.org_id and q.id <> p.id and q.status = 'succeeded'
                          and q.method = p.method and q.reference = p.reference)`;
  }
}

function staffOnly(ctx: AuthzCtx): void {
  if (authorize(ctx, "ledger.view") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}

export interface ReconciliationDeps extends BillingDeps {
  limits?: BillingDeps["limits"] & { SETTLEMENT_EXPECTED_DAYS?: number };
}

const expectedDaysOf = (deps: ReconciliationDeps) =>
  deps.limits?.SETTLEMENT_EXPECTED_DAYS ?? env().SETTLEMENT_EXPECTED_DAYS;

/** The number of items of each kind (the page's tiles): the same queries as the lists. */
export async function reconciliationCounts(
  ctx: AuthzCtx,
  deps: ReconciliationDeps = {},
): Promise<Record<ReconciliationKind, number>> {
  staffOnly(ctx);
  const now = clockOf(deps).now();
  const days = expectedDaysOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const counts = {} as Record<ReconciliationKind, number>;
      for (const kind of RECONCILIATION_KINDS) {
        const { rows } = await tx.execute<{ n: string }>(
          sql`select count(*)::text as n from (${baseOf(kind, ctx, now, days)}) q`,
        );
        counts[kind] = Number(rows[0]!.n);
      }
      return counts;
    },
    deps.database ?? db(),
  );
}

export const listReconciliationSchema = z.strictObject({
  kind: z.enum(RECONCILIATION_KINDS, { error: "Pick a list." }),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface ReconciliationPage {
  rows: ReconciliationRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** One kind's list, newest first, a page at a time. */
export async function listReconciliation(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listReconciliationSchema>,
  deps: ReconciliationDeps = {},
): Promise<ReconciliationPage> {
  staffOnly(ctx);
  const input = listReconciliationSchema.parse(rawInput);
  const now = clockOf(deps).now();
  const base = baseOf(input.kind, ctx, now, expectedDaysOf(deps));
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  return withTenant(
    ctx,
    async (tx) => {
      const { rows: counted } = await tx.execute<{ n: string }>(
        sql`select count(*)::text as n from (${base}) q`,
      );
      const { rows } = await tx.execute<{
        key: string;
        payment_id: string | null;
        settlement_id: string | null;
        resident_name: string | null;
        property_name: string | null;
        amount: string;
        on_date: string | null;
        detail: string;
        proof_document_id: string | null;
      }>(sql`
        select key, payment_id, settlement_id, resident_name, property_name, amount::text as amount,
               on_date, detail, proof_document_id
          from (${base}) q
         order by sort_at desc nulls last, key
         limit ${pageSize} offset ${(page - 1) * pageSize}`);
      return {
        rows: rows.map((row) => ({
          key: row.key,
          paymentId: row.payment_id,
          settlementId: row.settlement_id,
          residentName: row.resident_name,
          propertyName: row.property_name,
          amountPaise: Number(row.amount),
          on: row.on_date,
          detail: row.detail,
          proofDocumentId: row.proof_document_id,
        })),
        total: Number(counted[0]!.n),
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export interface MatchCandidate {
  paymentId: string;
  label: string;
}

/**
 * The online payments a settlement of `grossPaise` could be matched to: the organisation's
 * unmatched online payments of the same amount (not reversed), in the caller's scope. For the
 * "Match" picker.
 */
export async function listMatchCandidates(
  ctx: AuthzCtx,
  grossPaise: number,
  deps: ReconciliationDeps = {},
): Promise<MatchCandidate[]> {
  staffOnly(ctx);
  return withTenant(
    ctx,
    async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        name: string;
        status: string;
        on: string;
      }>(sql`
        select p.id, r.full_name as name, p.status, coalesce(p.received_on, p.created_at::date)::text as on
          from payments p join residents r on r.id = p.resident_id and r.org_id = p.org_id
         where p.org_id = ${ctx.orgId} and p.method = 'online' and p.status <> 'reversed'
           and p.amount_paise = ${grossPaise}
           and not exists (select 1 from provider_settlements s where s.matched_payment_id = p.id)
           and ${propertyScope(ctx, sql`p.property_id`)}
         order by p.created_at desc limit 20`);
      return rows.map((row) => ({
        paymentId: row.id,
        label: `${row.name}, ${row.on} (${row.status})`,
      }));
    },
    deps.database ?? db(),
  );
}
