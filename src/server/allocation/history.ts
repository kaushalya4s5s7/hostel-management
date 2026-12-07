import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { systemClock } from "../adapters/clock";
import { db } from "../db/client";
import { beds, properties, rooms, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { loadResident, loadResidentOwnOrStaff } from "../residents/common";
import { idField, notFound, periodEnd, periodStart, type AllocationDeps } from "./common";

/** What the shown status of a hold or stay is: a hold past its expiry reads as expired. */
export type StayStatus = "active" | "ended" | "cancelled" | "expired";

export interface StayView {
  id: string;
  kind: "hold" | "stay";
  /** An active hold whose expiry has passed reads as `expired` before any write marks it. */
  status: StayStatus;
  /** Expected arrival (reserved) or checked in (occupancy); null for a hold. */
  phase: "hold" | "expected" | "checked_in";
  propertyId: string;
  propertyName: string;
  bedId: string;
  bedCode: string;
  roomNumber: string;
  /** Calendar dates (`YYYY-MM-DD`); `endDate` is exclusive and null while open-ended. */
  startDate: string;
  endDate: string | null;
  holdExpiresAt: Date | null;
  monthlyRatePaise: number | null;
  depositPaise: number | null;
  billingCycle: "monthly" | "quarterly" | "semester" | "annual" | null;
  billingStart: string | null;
  checkedInAt: Date | null;
  rulesAckAt: Date | null;
  keysIssued: boolean | null;
  backdated: boolean;
  previousStayId: string | null;
  fromHoldId: string | null;
  transferReason: string | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
  createdAt: Date;
}

export const listStaysSchema = z.strictObject({ residentId: idField });

/**
 * `listStays` (`resident.view`, staff in scope, F6.3, AC14): every hold and stay of a resident,
 * newest first, with property, room, bed, dates, terms, check-in details, the reasons of a
 * cancel or transfer and the transfer link. A resident outside the caller's scope or another
 * organisation's → `NOT_FOUND`.
 */
export async function listStays(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listStaysSchema>,
  deps: AllocationDeps = {},
): Promise<StayView[]> {
  const { residentId } = listStaysSchema.parse(rawInput);
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResident(tx, ctx, "resident.view", residentId);
      const now = clock.now();
      const rows = await tx
        .select({
          stay: stays,
          propertyName: properties.name,
          bedCode: beds.code,
          roomNumber: rooms.number,
        })
        .from(stays)
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(properties, eq(properties.id, stays.propertyId))
        .where(eq(stays.residentId, resident.id))
        .orderBy(desc(stays.createdAt), desc(stays.id));
      return rows.map(({ stay, propertyName, bedCode, roomNumber }) => ({
        id: stay.id,
        kind: stay.kind,
        status:
          stay.kind === "hold" && stay.status === "active" && stay.holdExpiresAt! <= now
            ? ("expired" as const)
            : stay.status,
        phase:
          stay.kind === "hold"
            ? ("hold" as const)
            : stay.checkedInAt
              ? ("checked_in" as const)
              : ("expected" as const),
        propertyId: stay.propertyId,
        propertyName,
        bedId: stay.bedId,
        bedCode,
        roomNumber,
        startDate: periodStart(stay.period),
        endDate: periodEnd(stay.period),
        holdExpiresAt: stay.holdExpiresAt,
        monthlyRatePaise: stay.monthlyRatePaise,
        depositPaise: stay.depositPaise,
        billingCycle: stay.billingCycle,
        billingStart: stay.billingStart,
        checkedInAt: stay.checkedInAt,
        rulesAckAt: stay.rulesAckAt,
        keysIssued: stay.keysIssued,
        backdated: stay.backdated,
        previousStayId: stay.previousStayId,
        fromHoldId: stay.fromHoldId,
        transferReason: stay.transferReason,
        cancelReason: stay.cancelReason,
        cancelledAt: stay.cancelledAt,
        createdAt: stay.createdAt,
      }));
    },
    deps.database ?? db(),
  );
}

/**
 * When the resident accepted the house rules during onboarding (`resident.view`), for the
 * check-in form to show; null when they haven't. Staff still confirm the acknowledgement at
 * check-in: this is shown, not required.
 */
export async function residentRulesAcceptedAt(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listStaysSchema>,
  deps: AllocationDeps = {},
): Promise<Date | null> {
  const { residentId } = listStaysSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => (await loadResident(tx, ctx, "resident.view", residentId)).rulesAckAt,
    deps.database ?? db(),
  );
}

export interface OwnStay {
  id: string;
  /** An expected arrival (`expected`) or a bed the resident lives in (`checked_in`). */
  phase: "expected" | "checked_in";
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  /** Calendar date: the expected arrival, or the day they moved in. */
  startDate: string;
  monthlyRatePaise: number;
  billingCycle: "monthly" | "quarterly" | "semester" | "annual";
}

export const ownStaySchema = z.strictObject({
  residentId: idField,
  /** A specific stay of that resident; another resident's, or a hold, is `NOT_FOUND`. */
  stayId: idField.optional(),
});

/**
 * `ownStay` (`resident.view` ◐, FR-15 "room details", AC15): the signed-in resident's own
 * expected arrival, or the bed they live in. A hold is internal and never shown. Another
 * resident's id, or a stay id that isn't theirs or is a hold → `NOT_FOUND`. Null when they have
 * no arrival or stay yet.
 */
export async function ownStay(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ownStaySchema>,
  deps: AllocationDeps = {},
): Promise<OwnStay | null> {
  const input = ownStaySchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", input.residentId);
      const rows = await tx
        .select({
          stay: stays,
          propertyName: properties.name,
          bedCode: beds.code,
          roomNumber: rooms.number,
        })
        .from(stays)
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(properties, eq(properties.id, stays.propertyId))
        .where(
          and(
            eq(stays.residentId, resident.id),
            eq(stays.kind, "stay"),
            eq(stays.status, "active"),
            input.stayId === undefined ? undefined : eq(stays.id, input.stayId),
          ),
        )
        .orderBy(desc(stays.createdAt));
      if (input.stayId !== undefined && rows.length === 0) throw notFound();
      // Living in a bed outranks an arrival still to come.
      const row = rows.find((r) => r.stay.checkedInAt !== null) ?? rows[0];
      if (!row) return null;
      return {
        id: row.stay.id,
        phase: row.stay.checkedInAt !== null ? ("checked_in" as const) : ("expected" as const),
        propertyName: row.propertyName,
        roomNumber: row.roomNumber,
        bedCode: row.bedCode,
        startDate: periodStart(row.stay.period),
        monthlyRatePaise: row.stay.monthlyRatePaise!,
        billingCycle: row.stay.billingCycle!,
      };
    },
    deps.database ?? db(),
  );
}
