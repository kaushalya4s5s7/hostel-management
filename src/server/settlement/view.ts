import "server-only";
import { and, asc, count, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { periodContaining } from "@/lib/billing/periods";
import {
  RESIDENT_VISIBLE_STATUSES,
  SETTLEMENT_STATUSES,
  paidBreakdown,
  settlementFigures,
  shortfallSuggestion,
  type PaidBreakdown,
  type SettlementFigures,
  type SettlementStatus,
} from "@/lib/settlement";
import { db } from "../db/client";
import {
  documents,
  notices,
  properties,
  residents,
  refunds,
  settlementDeductions,
  settlements,
  stays,
} from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { residentBalances } from "../ledger";
import { forbidden, idField, notFound, pageSizeOf, UUID, type SettlementDeps } from "./common";
import type { ChecklistCondition, DeductionCategory } from "@/lib/settlement";

export interface DeductionView {
  id: string;
  category: DeductionCategory;
  description: string;
  amountPaise: number;
  evidenceDocumentId: string | null;
  position: number;
}

export interface InspectionItem {
  area: string;
  condition: ChecklistCondition;
  note?: string;
}

export interface SettlementView {
  id: string;
  stayId: string;
  residentId: string;
  propertyId: string;
  status: SettlementStatus;
  inspection: { items: InspectionItem[]; notes: string | null; at: Date } | null;
  deductions: DeductionView[];
  /** Uploaded evidence files, oldest first (staff only: a resident sees them once submitted). */
  evidence: { id: string; fileName: string }[];
  /** Live from the ledger until approval, stored afterwards. */
  figures: SettlementFigures;
  figuresStored: boolean;
  /**
   * The part of `figures.H` (the deposit invoiced) that was paid. The rest is an unpaid deposit
   * invoice: it is in dues, so the dues offset cancels it and it is never refunded.
   */
  depositPaidPaise: number;
  /** The figures read by payment: what was paid, and the dues offset without the unpaid deposit. */
  paid: PaidBreakdown;
  /** A suggested `notice_shortfall` deduction in paise: 0 when none (never saved by itself). */
  shortfallSuggestionPaise: number;
  submittedAt: Date | null;
  submissionCount: number;
  submittedByUserId: string | null;
  disputeReason: string | null;
  disputedAt: Date | null;
  disputeResponse: string | null;
  returnReason: string | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  /** The recorded refund, once there is one. */
  refund: { amountPaise: number; method: string; paidOn: string; reference: string | null } | null;
}

/** The settlement row, its deductions, the figures and the shortfall suggestion. */
export async function viewOf(
  tx: Transaction,
  orgId: string,
  row: typeof settlements.$inferSelect,
  options: { evidence: boolean },
): Promise<SettlementView> {
  const deductions = await tx
    .select()
    .from(settlementDeductions)
    .where(
      and(eq(settlementDeductions.settlementId, row.id), eq(settlementDeductions.orgId, orgId)),
    )
    .orderBy(asc(settlementDeductions.position));
  const amounts = deductions.map((d) => d.amountPaise);
  let figures: SettlementFigures;
  const stored = row.refundablePaise !== null;
  if (stored) {
    const O = row.duesOffsetPaise!;
    const C = row.creditDuePaise!;
    const U = row.remainingDuesPaise!;
    figures = {
      H: row.depositHeldPaise!,
      D: C > 0 ? -C : O + U,
      Q: row.deductionsPaise!,
      O,
      C,
      R: row.refundablePaise!,
      U,
    };
  } else {
    const balances = await residentBalances(tx, orgId, row.residentId);
    figures = settlementFigures({
      depositHeld: balances.depositHeldPaise,
      dues: balances.duesPaise,
      deductions: amounts,
    });
  }

  // Unpaid on the deposit invoices this settlement covers: those issued since the resident's
  // previous approved settlement and, once approved, up to this one's approval. The offset is a
  // ledger entry, not an allocation, so the figure stays the same after approval.
  const { rows: unpaidRows } = await tx.execute<{ unpaid: string }>(sql`
    select coalesce(sum(i.total_paise - coalesce(a.paid, 0)), 0)::text as unpaid
      from invoices i
      left join lateral (
        select sum(pa.amount_paise) as paid
          from payment_allocations pa
         where pa.org_id = i.org_id and pa.invoice_id = i.id and pa.released_at is null
           and pa.payment_id is not null -- money received, not a settlement's own allocation
      ) a on true
     where i.org_id = ${orgId}::uuid and i.resident_id = ${row.residentId}::uuid
       and i.kind = 'deposit' and i.status <> 'void'
       and i.created_at <= coalesce(${row.approvedAt}::timestamptz, 'infinity'::timestamptz)
       and i.created_at > coalesce(
             (select max(s.approved_at) from settlements s
               where s.org_id = ${orgId}::uuid and s.resident_id = ${row.residentId}::uuid
                 and s.id <> ${row.id}::uuid and s.approved_at is not null
                 and s.approved_at
                     < coalesce(${row.approvedAt}::timestamptz, 'infinity'::timestamptz)),
             '-infinity'::timestamptz)`);
  const paid = paidBreakdown(figures, Number(unpaidRows[0]?.unpaid ?? 0));
  const depositPaidPaise = paid.depositPaid;

  let suggestion = 0;
  if (!stored) {
    const [stay] = await tx.select().from(stays).where(eq(stays.id, row.stayId));
    const [property] = await tx
      .select()
      .from(properties)
      .where(and(eq(properties.id, row.propertyId), eq(properties.orgId, orgId)));
    const [notice] = await tx
      .select()
      .from(notices)
      .where(and(eq(notices.stayId, row.stayId), ne(notices.status, "withdrawn")));
    if (stay && property && notice) {
      const end = /,(\d{4}-\d{2}-\d{2})\)/.exec(stay.period)?.[1] ?? null;
      const exitDate = stay.exitedAt ? end : notice.intendedExitDate;
      if (exitDate) {
        const period = periodContaining(exitDate, {
          cycle: "monthly",
          billingDay: property.billingDay,
          cycleStartMonth: 1,
        });
        suggestion = shortfallSuggestion(
          stay.monthlyRatePaise ?? 0,
          exitDate,
          notice.computedExitDate,
          period,
        );
      }
    }
  }

  let evidence: SettlementView["evidence"] = [];
  if (options.evidence) {
    evidence = await tx
      .select({ id: documents.id, fileName: documents.fileName })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.ownerType, "settlement"),
          eq(documents.ownerId, row.id),
          ne(documents.status, "pending_upload"),
        ),
      )
      .orderBy(asc(documents.createdAt), asc(documents.id));
  }

  const [refund] = await tx
    .select({
      amountPaise: refunds.amountPaise,
      method: refunds.method,
      paidOn: refunds.paidOn,
      reference: refunds.reference,
    })
    .from(refunds)
    .where(and(eq(refunds.settlementId, row.id), eq(refunds.orgId, orgId)));

  return {
    id: row.id,
    stayId: row.stayId,
    residentId: row.residentId,
    propertyId: row.propertyId,
    status: row.status,
    inspection:
      row.inspectedAt !== null
        ? {
            items: (row.inspectionItems ?? []) as InspectionItem[],
            notes: row.inspectionNotes,
            at: row.inspectedAt,
          }
        : null,
    deductions: deductions.map((d) => ({
      id: d.id,
      category: d.category,
      description: d.description,
      amountPaise: d.amountPaise,
      evidenceDocumentId: d.evidenceDocumentId,
      position: d.position,
    })),
    evidence,
    figures,
    figuresStored: stored,
    depositPaidPaise,
    paid,
    shortfallSuggestionPaise: suggestion,
    submittedAt: row.submittedAt,
    submissionCount: row.submissionCount,
    submittedByUserId: row.submittedBy,
    disputeReason: row.disputeReason,
    disputedAt: row.disputedAt,
    disputeResponse: row.disputeResponse,
    returnReason: row.returnReason,
    approvedAt: row.approvedAt,
    approvedByUserId: row.approvedBy,
    refund: refund ?? null,
  };
}

export const settlementForStaySchema = z.strictObject({ stayId: idField });

/**
 * `settlementForStay` (`checkout.view`, staff in scope): the stay's live settlement with the live
 * figures, or null when none was prepared. An id outside the organisation or scope is `NOT_FOUND`.
 */
export async function settlementForStay(
  ctx: AuthzCtx,
  rawInput: z.input<typeof settlementForStaySchema>,
  deps: SettlementDeps = {},
): Promise<SettlementView | null> {
  const { stayId } = settlementForStaySchema.parse(rawInput);
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
  if (!UUID.test(stayId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      const [stay] = await tx
        .select({ propertyId: stays.propertyId })
        .from(stays)
        .where(and(eq(stays.id, stayId), eq(stays.orgId, ctx.orgId)));
      if (!stay) throw notFound();
      authorize(ctx, "checkout.view", { orgId: ctx.orgId, propertyId: stay.propertyId });
      const [row] = await tx
        .select()
        .from(settlements)
        .where(
          and(
            eq(settlements.stayId, stayId),
            eq(settlements.orgId, ctx.orgId),
            ne(settlements.status, "cancelled"),
          ),
        );
      return row ? viewOf(tx, ctx.orgId, row, { evidence: true }) : null;
    },
    deps.database ?? db(),
  );
}

/**
 * `ownSettlement` (the portal, a resident's `checkout.view` ◐, AC21): the signed-in resident's
 * latest settlement that is visible to them (a draft, returned or cancelled one is not), with its
 * figures and evidence; null when there is none.
 */
export async function ownSettlement(
  ctx: AuthzCtx,
  deps: SettlementDeps = {},
): Promise<SettlementView | null> {
  if (authorize(ctx, "checkout.view") !== "own") throw forbidden();
  return withTenant(
    ctx,
    async (tx) => {
      const [own] = await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)));
      if (!own) throw notFound();
      const [row] = await tx
        .select()
        .from(settlements)
        .where(
          and(
            eq(settlements.orgId, ctx.orgId),
            eq(settlements.residentId, own.id),
            inArray(settlements.status, [...RESIDENT_VISIBLE_STATUSES]),
          ),
        )
        .orderBy(desc(settlements.createdAt), desc(settlements.id))
        .limit(1);
      return row ? viewOf(tx, ctx.orgId, row, { evidence: true }) : null;
    },
    deps.database ?? db(),
  );
}

export const listSettlementsSchema = z.strictObject({
  propertyId: z.uuid({ error: "Choose a property." }).optional(),
  status: z.enum(SETTLEMENT_STATUSES, { error: "Choose a status." }).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface SettlementSummary {
  id: string;
  stayId: string;
  residentName: string;
  propertyName: string;
  status: SettlementStatus;
  createdAt: Date;
  refundablePaise: number | null;
}

export interface SettlementPage {
  settlements: SettlementSummary[];
  total: number;
  page: number;
  pageSize: number;
}

function scopeOf(ctx: AuthzCtx): SQL | undefined {
  if (ctx.propertyScope === "all") return undefined;
  return ctx.propertyScope.length === 0
    ? sql`false`
    : inArray(settlements.propertyId, [...ctx.propertyScope]);
}

/** `listSettlements` (`checkout.view`, staff in scope): newest first, `PAGE_SIZE` per page. */
export async function listSettlements(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listSettlementsSchema> = {},
  deps: SettlementDeps = {},
): Promise<SettlementPage> {
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
  const input = listSettlementsSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const where = and(
    eq(settlements.orgId, ctx.orgId),
    scopeOf(ctx),
    input.status ? eq(settlements.status, input.status) : ne(settlements.status, "cancelled"),
    input.propertyId ? eq(settlements.propertyId, input.propertyId) : undefined,
  );
  return withTenant(
    ctx,
    async (tx) => {
      const [counted] = await tx.select({ total: count() }).from(settlements).where(where);
      const rows = await tx
        .select({
          id: settlements.id,
          stayId: settlements.stayId,
          residentName: residents.fullName,
          propertyName: properties.name,
          status: settlements.status,
          createdAt: settlements.createdAt,
          refundablePaise: settlements.refundablePaise,
        })
        .from(settlements)
        .innerJoin(residents, eq(residents.id, settlements.residentId))
        .innerJoin(properties, eq(properties.id, settlements.propertyId))
        .where(where)
        .orderBy(desc(settlements.createdAt), desc(settlements.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { settlements: rows, total: counted?.total ?? 0, page, pageSize };
    },
    deps.database ?? db(),
  );
}

/** Settlements waiting for approval (the Checkout tile), in the caller's scope. */
export async function waitingForApproval(
  ctx: AuthzCtx,
  deps: SettlementDeps = {},
): Promise<number> {
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
  return withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select({ total: count() })
        .from(settlements)
        .where(
          and(
            eq(settlements.orgId, ctx.orgId),
            scopeOf(ctx),
            eq(settlements.status, "pending_approval"),
          ),
        );
      return row?.total ?? 0;
    },
    deps.database ?? db(),
  );
}

/** Settlements approved and waiting for their refund (the Checkout tile). */
export async function refundsToRecord(ctx: AuthzCtx, deps: SettlementDeps = {}): Promise<number> {
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
  return withTenant(
    ctx,
    async (tx) => {
      const [row] = await tx
        .select({ total: count() })
        .from(settlements)
        .where(
          and(eq(settlements.orgId, ctx.orgId), scopeOf(ctx), eq(settlements.status, "approved")),
        );
      return row?.total ?? 0;
    },
    deps.database ?? db(),
  );
}
