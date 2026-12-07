import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { beds, blocks, floors, properties, roomTypes, rooms, stays } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { loadResidentOwnOrStaff } from "../residents/common";
import { idField, periodEnd, periodStart, type AllocationDeps } from "./common";

/*
 * The resident's own room and stay history for the portal (resident-portal-02, F15.1). Both read
 * through `resident.view` ◐ own: another resident's id is `NOT_FOUND`. They select the resident's
 * own stays only, and no column of any other resident, so a shared room names nobody else.
 */

export const ownRoomSchema = z.strictObject({ residentId: idField });

export interface OwnRoom {
  stayId: string;
  /** `ended` is the last stay of a former resident. */
  phase: "expected" | "checked_in" | "ended";
  propertyName: string;
  address: string;
  blockName: string | null;
  floorLabel: string | null;
  roomNumber: string;
  roomTypeName: string;
  capacity: number;
  amenities: string[];
  bedCode: string;
  /** Check-in date, or the expected arrival date (calendar dates, `YYYY-MM-DD`). */
  startDate: string;
  /** Exclusive end; set for an ended stay. */
  endDate: string | null;
  monthlyRatePaise: number;
  depositPaise: number;
  billingCycle: "monthly" | "quarterly" | "semester" | "annual";
  /** The property's notice period ("Give 30 days' notice"). */
  noticeDays: number;
}

/**
 * The resident's current stay (living in a bed outranks an arrival still to come), else their
 * last ended one, with the property, room, bed, snapshot terms and the property's notice days.
 * Null when they have never had a stay.
 */
export async function ownRoom(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ownRoomSchema>,
  deps: AllocationDeps = {},
): Promise<OwnRoom | null> {
  const { residentId } = ownRoomSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", residentId);
      const rows = await tx
        .select({
          stay: stays,
          propertyName: properties.name,
          address: properties.address,
          noticeDays: properties.noticeDays,
          blockName: blocks.name,
          floorLabel: floors.label,
          roomNumber: rooms.number,
          roomTypeName: roomTypes.name,
          capacity: roomTypes.capacity,
          amenities: roomTypes.amenities,
          bedCode: beds.code,
        })
        .from(stays)
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .innerJoin(properties, eq(properties.id, stays.propertyId))
        .leftJoin(blocks, eq(blocks.id, rooms.blockId))
        .leftJoin(floors, eq(floors.id, rooms.floorId))
        .where(
          and(
            eq(stays.orgId, ctx.orgId),
            eq(stays.residentId, resident.id),
            eq(stays.kind, "stay"),
            inArray(stays.status, ["active", "ended"]),
          ),
        )
        .orderBy(desc(stays.createdAt));
      const active = rows.filter((row) => row.stay.status === "active");
      const row =
        active.find((r) => r.stay.checkedInAt !== null) ??
        active[0] ??
        [...rows].sort((a, b) =>
          (periodEnd(b.stay.period) ?? "").localeCompare(periodEnd(a.stay.period) ?? ""),
        )[0];
      if (!row) return null;
      return {
        stayId: row.stay.id,
        phase:
          row.stay.status === "ended"
            ? ("ended" as const)
            : row.stay.checkedInAt !== null
              ? ("checked_in" as const)
              : ("expected" as const),
        propertyName: row.propertyName,
        address: row.address,
        blockName: row.blockName,
        floorLabel: row.floorLabel,
        roomNumber: row.roomNumber,
        roomTypeName: row.roomTypeName,
        capacity: row.capacity,
        amenities: row.amenities,
        bedCode: row.bedCode,
        startDate: periodStart(row.stay.period),
        endDate: periodEnd(row.stay.period),
        monthlyRatePaise: row.stay.monthlyRatePaise!,
        depositPaise: row.stay.depositPaise!,
        billingCycle: row.stay.billingCycle!,
        noticeDays: row.noticeDays,
      };
    },
    deps.database ?? db(),
  );
}

export interface OwnStayHistoryEntry {
  id: string;
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  startDate: string;
  endDate: string | null;
  /** `current` (living there or arriving), `transferred` (moved to another bed), `ended`. */
  outcome: "current" | "transferred" | "ended";
}

/** The resident's own stays (not holds, not cancelled ones), newest first. */
export async function ownStayHistory(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ownRoomSchema>,
  deps: AllocationDeps = {},
): Promise<OwnStayHistoryEntry[]> {
  const { residentId } = ownRoomSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const resident = await loadResidentOwnOrStaff(tx, ctx, "resident.view", residentId);
      const rows = await tx
        .select({
          stay: stays,
          propertyName: properties.name,
          roomNumber: rooms.number,
          bedCode: beds.code,
        })
        .from(stays)
        .innerJoin(beds, eq(beds.id, stays.bedId))
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(properties, eq(properties.id, stays.propertyId))
        .where(
          and(
            eq(stays.orgId, ctx.orgId),
            eq(stays.residentId, resident.id),
            eq(stays.kind, "stay"),
            inArray(stays.status, ["active", "ended"]),
          ),
        )
        .orderBy(desc(stays.createdAt), asc(stays.id));
      // A stay that a later stay continues was ended by a transfer.
      const continued = new Set(rows.map((row) => row.stay.previousStayId));
      return rows.map((row) => ({
        id: row.stay.id,
        propertyName: row.propertyName,
        roomNumber: row.roomNumber,
        bedCode: row.bedCode,
        startDate: periodStart(row.stay.period),
        endDate: periodEnd(row.stay.period),
        outcome:
          row.stay.status === "active"
            ? ("current" as const)
            : continued.has(row.stay.id)
              ? ("transferred" as const)
              : ("ended" as const),
      }));
    },
    deps.database ?? db(),
  );
}
