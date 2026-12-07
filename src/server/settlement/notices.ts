import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db } from "../db/client";
import { beds, notices, properties, residents, rooms, settlements, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import {
  addDays,
  dateField,
  forbidden,
  idempotencyKeyField,
  idField,
  notFound,
  pageSizeOf,
  REASON_MAX,
  UUID,
  uniqueViolation,
  validation,
  type SettlementDeps,
} from "./common";

/*
 * Notices (F10.1, spec checkout-and-settlement): a resident's timestamped intention to leave. The
 * original is written once (a database trigger refuses any change to it); to change a date the
 * notice is withdrawn and a new one given. Lock order everywhere: resident, property (shared),
 * stay, notice.
 */

export type NoticeRecord = typeof notices.$inferSelect;

/** What `notices.original` keeps: the notice as it was given, never changed afterwards. */
export interface NoticeOriginal {
  submittedAt: string;
  submittedByUserId: string;
  submittedByRole: string;
  intendedExitDate: string | null;
  noticeDays: number;
  computedExitDate: string;
  timeZone: string;
  reason: string | null;
}

const optionalText = z
  .string({ error: "Enter text." })
  .trim()
  .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`)
  .transform((value) => (value === "" ? undefined : value))
  .optional();

export const submitNoticeSchema = z.strictObject({
  /** Staff name the stay; a resident's own current stay is implied when absent. */
  stayId: idField.optional(),
  /** The date the resident names (today or later, in the property's time zone). */
  intendedExitDate: dateField("the date you plan to leave").optional(),
  /** Required when staff record the notice on the resident's behalf. */
  reason: optionalText,
  idempotencyKey: idempotencyKeyField,
});

export interface SubmittedNotice {
  noticeId: string;
  stayId: string;
  computedExitDate: string;
  status: NoticeRecord["status"];
  /** True when a retry with the same key returned the first notice. */
  existing: boolean;
}

function resultOf(row: NoticeRecord, existing: boolean): SubmittedNotice {
  return {
    noticeId: row.id,
    stayId: row.stayId,
    computedExitDate: row.computedExitDate,
    status: row.status,
    existing,
  };
}

/**
 * `submitNotice` (`checkout.manage`, a resident for their own stay, AC1, AC2). Only a checked-in,
 * active stay takes a notice (`INVALID_TRANSITION` for a hold, an expected arrival or an ended
 * stay); one active notice per stay (`NOTICE_EXISTS`); an intended date before today and staff
 * without a reason are `VALIDATION_FAILED`. `submitted_at` is the clock's now; the computed exit
 * date is the submission day in the property's time zone plus its `notice_days`. The resident
 * becomes `notice`. A retry with the same key returns the first notice. Audited as
 * `notice.submitted`.
 */
export async function submitNotice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof submitNoticeSchema>,
  deps: SettlementDeps = {},
): Promise<SubmittedNotice> {
  const input = submitNoticeSchema.parse(rawInput);
  authorize(ctx, "checkout.manage");
  const isResident = ctx.role === "resident";
  if (!isResident && !input.stayId) throw validation("stayId", "Choose the stay.");
  if (!isResident && !input.reason) {
    throw validation("reason", "Give a reason for recording the notice on their behalf.");
  }
  const clock = deps.clock ?? systemClock;
  const database = deps.database ?? db();

  const firstResult = () =>
    withTenant(
      ctx,
      async (tx) => {
        const [first] = await tx
          .select()
          .from(notices)
          .where(
            and(eq(notices.orgId, ctx.orgId), eq(notices.idempotencyKey, input.idempotencyKey)),
          );
        if (!first || first.submittedBy !== ctx.userId) return null;
        return resultOf(first, true);
      },
      database,
    );

  try {
    return await withTenant(
      ctx,
      async (tx): Promise<SubmittedNotice> => {
        const now = clock.now();
        // A retry is looked up first.
        const [first] = await tx
          .select()
          .from(notices)
          .where(
            and(eq(notices.orgId, ctx.orgId), eq(notices.idempotencyKey, input.idempotencyKey)),
          );
        if (first) {
          if (first.submittedBy !== ctx.userId) {
            throw validation("idempotencyKey", "Reload the page and try again.");
          }
          return resultOf(first, true);
        }

        // Which stay: staff name it, a resident's own current stay is implied.
        let stayId = input.stayId;
        if (isResident && !stayId) {
          const [own] = await tx
            .select({ id: stays.id })
            .from(stays)
            .innerJoin(residents, eq(residents.id, stays.residentId))
            .where(
              and(
                eq(stays.orgId, ctx.orgId),
                eq(residents.userId, ctx.userId),
                eq(stays.kind, "stay"),
                eq(stays.status, "active"),
              ),
            )
            .orderBy(desc(stays.createdAt))
            .limit(1);
          if (!own) {
            throw new AppError(
              "INVALID_TRANSITION",
              "You don't have a current stay to give notice for. Ask the office.",
            );
          }
          stayId = own.id;
        }
        if (!stayId || !UUID.test(stayId)) throw notFound();

        const [seen] = await tx
          .select()
          .from(stays)
          .where(and(eq(stays.id, stayId), eq(stays.orgId, ctx.orgId)));
        if (!seen) throw notFound();
        const [resident] = await tx
          .select()
          .from(residents)
          .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
          .for("update");
        if (!resident) throw notFound();
        authorize(ctx, "checkout.manage", {
          orgId: ctx.orgId,
          propertyId: seen.propertyId,
          residentUserId: resident.userId,
        });
        const [property] = await tx
          .select()
          .from(properties)
          .where(and(eq(properties.id, seen.propertyId), eq(properties.orgId, ctx.orgId)))
          .for("share");
        if (!property) throw notFound();
        const [stay] = await tx.select().from(stays).where(eq(stays.id, seen.id)).for("update");
        if (!stay) throw notFound();

        if (stay.kind !== "stay" || stay.status !== "active" || stay.checkedInAt === null) {
          throw new AppError(
            "INVALID_TRANSITION",
            stay.kind === "stay" && stay.status === "active"
              ? "Notice can be given once the resident has checked in. Cancel the allocation instead."
              : stay.kind === "hold"
                ? "A hold has no notice. Cancel the allocation instead."
                : "This stay is no longer current, so it can't take a notice.",
          );
        }

        const today = propertyDate(now, property.timezone);
        if (input.intendedExitDate !== undefined && input.intendedExitDate < today) {
          throw validation("intendedExitDate", "The date can't be in the past.");
        }
        const [active] = await tx
          .select({ id: notices.id })
          .from(notices)
          .where(and(eq(notices.stayId, stay.id), eq(notices.status, "active")))
          .for("update");
        if (active) {
          throw new AppError("NOTICE_EXISTS", "A notice is already active for this stay.");
        }

        const computedExitDate = addDays(today, property.noticeDays);
        const original: NoticeOriginal = {
          submittedAt: now.toISOString(),
          submittedByUserId: ctx.userId,
          submittedByRole: ctx.role,
          intendedExitDate: input.intendedExitDate ?? null,
          noticeDays: property.noticeDays,
          computedExitDate,
          timeZone: property.timezone,
          reason: input.reason ?? null,
        };
        const [row] = await tx
          .insert(notices)
          .values({
            orgId: ctx.orgId,
            propertyId: stay.propertyId,
            stayId: stay.id,
            residentId: resident.id,
            submittedAt: now,
            submittedBy: ctx.userId,
            submittedRole: ctx.role,
            intendedExitDate: input.intendedExitDate ?? null,
            computedExitDate,
            reason: input.reason ?? null,
            original,
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        await tx
          .update(residents)
          .set({ status: "notice", updatedAt: now })
          .where(eq(residents.id, resident.id));
        await recordAudit(tx, {
          orgId: ctx.orgId,
          actor: { userId: ctx.userId, role: ctx.role },
          action: "notice.submitted",
          entity: { type: "notice", id: row!.id },
          propertyId: stay.propertyId,
          reason: input.reason ?? null,
          before: { residentStatus: resident.status },
          after: {
            stayId: stay.id,
            residentId: resident.id,
            computedExitDate,
            intendedExitDate: input.intendedExitDate ?? null,
            noticeDays: property.noticeDays,
            onBehalf: !isResident,
          },
        });
        return resultOf(row!, false);
      },
      database,
    );
  } catch (error) {
    // The constraints decide the races (outside the failed transaction, retro R58).
    const violated = uniqueViolation(error);
    if (violated === "notices_one_active_per_stay") {
      throw new AppError("NOTICE_EXISTS", "A notice is already active for this stay.");
    }
    if (violated === "notices_org_idempotency_key") {
      const first = await firstResult();
      if (first) return first;
    }
    throw error;
  }
}

export const withdrawNoticeSchema = z.strictObject({
  noticeId: idField,
  reason: z
    .string({ error: "Give a reason." })
    .trim()
    .min(1, "Give a reason.")
    .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
});

export interface WithdrawnNotice {
  noticeId: string;
  stayId: string;
  status: "withdrawn";
}

/**
 * `withdrawNotice` (`checkout.manage`, a resident for a notice they gave themselves, AC4): only
 * an active notice (`INVALID_TRANSITION` after exit or a second withdrawal). A resident can't
 * withdraw a notice staff recorded (`FORBIDDEN`). The original stays as it was; the resident
 * returns to `active`. Audited as `notice.withdrawn`.
 */
export async function withdrawNotice(
  ctx: AuthzCtx,
  rawInput: z.input<typeof withdrawNoticeSchema>,
  deps: SettlementDeps = {},
): Promise<WithdrawnNotice> {
  const input = withdrawNoticeSchema.parse(rawInput);
  authorize(ctx, "checkout.manage");
  if (!UUID.test(input.noticeId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx): Promise<WithdrawnNotice> => {
      const now = clock.now();
      const [seen] = await tx
        .select()
        .from(notices)
        .where(and(eq(notices.id, input.noticeId), eq(notices.orgId, ctx.orgId)));
      if (!seen) throw notFound();
      const [resident] = await tx
        .select()
        .from(residents)
        .where(and(eq(residents.id, seen.residentId), eq(residents.orgId, ctx.orgId)))
        .for("update");
      if (!resident) throw notFound();
      authorize(ctx, "checkout.manage", {
        orgId: ctx.orgId,
        propertyId: seen.propertyId,
        residentUserId: resident.userId,
      });
      await tx.select({ id: stays.id }).from(stays).where(eq(stays.id, seen.stayId)).for("update");
      const [notice] = await tx.select().from(notices).where(eq(notices.id, seen.id)).for("update");
      if (!notice) throw notFound();
      if (notice.status !== "active") {
        throw new AppError(
          "INVALID_TRANSITION",
          notice.status === "completed"
            ? "The resident has already moved out, so the notice can't be withdrawn."
            : "This notice was already withdrawn.",
        );
      }
      if (ctx.role === "resident" && notice.submittedBy !== ctx.userId) {
        throw forbidden();
      }

      // A draft or returned settlement of the stay is cancelled with the notice; a submitted
      // one (waiting for approval, disputed) refuses the withdrawal.
      const [draft] = await tx
        .select()
        .from(settlements)
        .where(and(eq(settlements.stayId, notice.stayId), ne(settlements.status, "cancelled")))
        .for("update");
      if (draft && draft.status !== "draft" && draft.status !== "returned") {
        throw new AppError(
          "INVALID_TRANSITION",
          "Ask the office to return the settlement first, then withdraw the notice.",
        );
      }
      if (draft) {
        await tx
          .update(settlements)
          .set({ status: "cancelled", updatedAt: now })
          .where(eq(settlements.id, draft.id));
      }
      await tx
        .update(notices)
        .set({
          status: "withdrawn",
          withdrawnAt: now,
          withdrawnBy: ctx.userId,
          withdrawalReason: input.reason,
        })
        .where(eq(notices.id, notice.id));
      await tx
        .update(residents)
        .set({ status: "active", updatedAt: now })
        .where(and(eq(residents.id, resident.id), eq(residents.status, "notice")));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "notice.withdrawn",
        entity: { type: "notice", id: notice.id },
        propertyId: notice.propertyId,
        reason: input.reason,
        before: { status: "active", computedExitDate: notice.computedExitDate },
        after: {
          status: "withdrawn",
          stayId: notice.stayId,
          residentId: resident.id,
          ...(draft ? { cancelledSettlementId: draft.id } : {}),
        },
      });
      return { noticeId: notice.id, stayId: notice.stayId, status: "withdrawn" };
    },
    deps.database ?? db(),
  );
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export interface NoticeView {
  id: string;
  stayId: string;
  residentId: string;
  propertyId: string;
  status: NoticeRecord["status"];
  submittedAt: Date;
  submittedByRole: string;
  /** Staff recorded it on the resident's behalf. */
  onBehalf: boolean;
  intendedExitDate: string | null;
  computedExitDate: string;
  reason: string | null;
  original: NoticeOriginal;
  withdrawnAt: Date | null;
  withdrawalReason: string | null;
  completedAt: Date | null;
}

function viewOf(row: NoticeRecord): NoticeView {
  return {
    id: row.id,
    stayId: row.stayId,
    residentId: row.residentId,
    propertyId: row.propertyId,
    status: row.status,
    submittedAt: row.submittedAt,
    submittedByRole: row.submittedRole,
    onBehalf: row.submittedRole !== "resident",
    intendedExitDate: row.intendedExitDate,
    computedExitDate: row.computedExitDate,
    reason: row.reason,
    original: row.original as NoticeOriginal,
    withdrawnAt: row.withdrawnAt,
    withdrawalReason: row.withdrawalReason,
    completedAt: row.completedAt,
  };
}

function scopeCondition(ctx: AuthzCtx): SQL | undefined {
  if (ctx.propertyScope === "all") return undefined;
  return ctx.propertyScope.length === 0
    ? sql`false`
    : inArray(notices.propertyId, [...ctx.propertyScope]);
}

/** A staff-only read: a resident's own record goes through the portal functions. */
function requireStaffView(ctx: AuthzCtx): void {
  if (authorize(ctx, "checkout.view") !== "all") throw forbidden();
}

export const listNoticesSchema = z.strictObject({
  propertyId: z.uuid({ error: "Choose a property." }).optional(),
  /** Default `active`. */
  status: z
    .enum(["active", "withdrawn", "completed", "all"], { error: "Choose a status." })
    .optional(),
  /** Part of the resident's name. */
  search: z.string().trim().max(100).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
});

export interface NoticeSummary {
  id: string;
  stayId: string;
  residentId: string;
  residentName: string;
  propertyId: string;
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  status: NoticeRecord["status"];
  submittedAt: Date;
  onBehalf: boolean;
  intendedExitDate: string | null;
  computedExitDate: string;
}

export interface NoticePage {
  notices: NoticeSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** `ilike` pattern for "contains", with the wildcard characters of the term escaped. */
function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * `listNotices` (`checkout.view`, staff in scope): notices by computed exit date, soonest first,
 * `PAGE_SIZE` per page; filters by property, status (default active) and resident name.
 */
export async function listNotices(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listNoticesSchema> = {},
  deps: SettlementDeps = {},
): Promise<NoticePage> {
  requireStaffView(ctx);
  const input = listNoticesSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const status = input.status ?? "active";
  const where = and(
    eq(notices.orgId, ctx.orgId),
    scopeCondition(ctx),
    status === "all" ? undefined : eq(notices.status, status),
    input.propertyId ? eq(notices.propertyId, input.propertyId) : undefined,
    input.search ? ilike(residents.fullName, containsPattern(input.search)) : undefined,
  );
  return withTenant(
    ctx,
    async (tx) => {
      const [counted] = await tx
        .select({ total: count() })
        .from(notices)
        .innerJoin(residents, eq(residents.id, notices.residentId))
        .where(where);
      const rows = await tx
        .select({
          id: notices.id,
          stayId: notices.stayId,
          residentId: notices.residentId,
          residentName: residents.fullName,
          propertyId: notices.propertyId,
          propertyName: properties.name,
          roomNumber: rooms.number,
          bedCode: beds.code,
          status: notices.status,
          submittedAt: notices.submittedAt,
          submittedRole: notices.submittedRole,
          intendedExitDate: notices.intendedExitDate,
          computedExitDate: notices.computedExitDate,
        })
        .from(notices)
        .innerJoin(residents, eq(residents.id, notices.residentId))
        .innerJoin(properties, eq(properties.id, notices.propertyId))
        .innerJoin(stays, eq(stays.id, notices.stayId))
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .where(where)
        .orderBy(asc(notices.computedExitDate), asc(notices.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        notices: rows.map(({ submittedRole, ...row }) => ({
          ...row,
          onBehalf: submittedRole !== "resident",
        })),
        total: counted?.total ?? 0,
        page,
        pageSize,
      };
    },
    deps.database ?? db(),
  );
}

export interface CheckoutTiles {
  activeNotices: number;
  /** Active notices whose intended (or else computed) exit date falls in the next 7 days. */
  exitsDue: number;
}

/** The Checkout page's tiles (`checkout.view`, staff in scope). */
export async function checkoutTiles(
  ctx: AuthzCtx,
  deps: SettlementDeps = {},
): Promise<CheckoutTiles> {
  requireStaffView(ctx);
  return withTenant(
    ctx,
    async (tx) => {
      const [active] = await tx
        .select({ total: count() })
        .from(notices)
        .where(
          and(eq(notices.orgId, ctx.orgId), scopeCondition(ctx), eq(notices.status, "active")),
        );
      const now = (deps.clock ?? systemClock).now();
      const [due] = await tx
        .select({ total: count() })
        .from(notices)
        .innerJoin(properties, eq(properties.id, notices.propertyId))
        .where(
          and(
            eq(notices.orgId, ctx.orgId),
            scopeCondition(ctx),
            eq(notices.status, "active"),
            sql`coalesce(${notices.intendedExitDate}, ${notices.computedExitDate})
                  between (${now.toISOString()}::timestamptz at time zone ${properties.timezone})::date
                      and (${now.toISOString()}::timestamptz at time zone ${properties.timezone})::date + 7`,
          ),
        );
      return { activeNotices: active?.total ?? 0, exitsDue: due?.total ?? 0 };
    },
    deps.database ?? db(),
  );
}

export const noticeForStaySchema = z.strictObject({ stayId: idField });

/**
 * `noticeForStay` (`checkout.view`, staff in scope): the stay's active notice, or its latest one
 * when none is active, or null. Another organisation's or an out-of-scope stay → `NOT_FOUND`.
 */
export async function noticeForStay(
  ctx: AuthzCtx,
  rawInput: z.input<typeof noticeForStaySchema>,
  deps: SettlementDeps = {},
): Promise<NoticeView | null> {
  const { stayId } = noticeForStaySchema.parse(rawInput);
  requireStaffView(ctx);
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
        .from(notices)
        .where(eq(notices.stayId, stayId))
        .orderBy(
          sql`case when ${notices.status} = 'active' then 0 else 1 end`,
          desc(notices.submittedAt),
        )
        .limit(1);
      return row ? viewOf(row) : null;
    },
    deps.database ?? db(),
  );
}

/** What the resident page's Checkout panel and the portal need about one stay. */
export interface CheckoutStatus {
  /** The resident's current checked-in stay, when there is one. */
  stayId: string | null;
  propertyName: string | null;
  noticeDays: number | null;
  /** The computed exit date if notice were given today (property time zone). */
  computedIfToday: string | null;
  notice: NoticeView | null;
}

async function statusOf(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  orgId: string,
  residentId: string,
  now: Date,
): Promise<CheckoutStatus> {
  const [current] = await tx
    .select({
      id: stays.id,
      propertyName: properties.name,
      noticeDays: properties.noticeDays,
      timezone: properties.timezone,
    })
    .from(stays)
    .innerJoin(properties, eq(properties.id, stays.propertyId))
    .where(
      and(
        eq(stays.orgId, orgId),
        eq(stays.residentId, residentId),
        eq(stays.kind, "stay"),
        eq(stays.status, "active"),
        sql`${stays.checkedInAt} is not null`,
      ),
    )
    .limit(1);
  const [latest] = await tx
    .select()
    .from(notices)
    .where(and(eq(notices.orgId, orgId), eq(notices.residentId, residentId)))
    .orderBy(
      sql`case when ${notices.status} = 'active' then 0 else 1 end`,
      desc(notices.submittedAt),
    )
    .limit(1);
  return {
    stayId: current?.id ?? null,
    propertyName: current?.propertyName ?? null,
    noticeDays: current?.noticeDays ?? null,
    computedIfToday: current
      ? addDays(propertyDate(now, current.timezone), current.noticeDays)
      : null,
    notice: latest ? viewOf(latest) : null,
  };
}

export const residentCheckoutSchema = z.strictObject({ residentId: idField });

/**
 * `residentCheckout` (`checkout.view`, staff in scope): the Checkout panel of a resident's page.
 * A resident outside the caller's scope or of another organisation → `NOT_FOUND`.
 */
export async function residentCheckout(
  ctx: AuthzCtx,
  rawInput: z.input<typeof residentCheckoutSchema>,
  deps: SettlementDeps = {},
): Promise<CheckoutStatus> {
  const { residentId } = residentCheckoutSchema.parse(rawInput);
  requireStaffView(ctx);
  if (!UUID.test(residentId)) throw notFound();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const [resident] = await tx
        .select({ id: residents.id, preferredPropertyId: residents.preferredPropertyId })
        .from(residents)
        .where(and(eq(residents.id, residentId), eq(residents.orgId, ctx.orgId)));
      if (!resident) throw notFound();
      authorize(ctx, "checkout.view", {
        orgId: ctx.orgId,
        propertyId: resident.preferredPropertyId,
      });
      return statusOf(tx, ctx.orgId, resident.id, clock.now());
    },
    deps.database ?? db(),
  );
}

/**
 * `ownNotice` (the portal, a resident's `checkout.view` ◐): the signed-in resident's own checkout
 * status. Staff and any role without the cell are refused before a query.
 */
export async function ownNotice(ctx: AuthzCtx, deps: SettlementDeps = {}): Promise<CheckoutStatus> {
  if (authorize(ctx, "checkout.view") !== "own") throw forbidden();
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const [own] = await tx
        .select({ id: residents.id })
        .from(residents)
        .where(and(eq(residents.orgId, ctx.orgId), eq(residents.userId, ctx.userId)));
      if (!own) throw notFound();
      return statusOf(tx, ctx.orgId, own.id, clock.now());
    },
    deps.database ?? db(),
  );
}
