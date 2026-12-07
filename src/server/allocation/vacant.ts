import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { propertyDate } from "@/lib/dates";
import { systemClock } from "../adapters/clock";
import { db } from "../db/client";
import { beds, roomTypes, rooms } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { authorizeProperty, loadProperty } from "../inventory/common";
import { currentRateIn } from "../inventory/rooms";
import { staysByBed } from "../inventory/stays";
import { idField, type AllocationDeps } from "./common";

export const vacantBedsSchema = z.strictObject({ propertyId: idField });

export interface VacantBed {
  id: string;
  roomNumber: string;
  bedCode: string;
  /** The room type's current rate card, in paise, for the forms' pre-fill; null before the first card. */
  monthlyPaise: number | null;
  depositPaise: number | null;
}

/**
 * The beds a resident could be held in or assigned to in a property: ready, not archived, no
 * live hold or stay (`property.view`, in scope). One read of the beds, one of their stays, one
 * rate per room type. The allocation write still re-checks everything under the bed's lock.
 */
export async function listVacantBeds(
  ctx: AuthzCtx,
  rawInput: z.input<typeof vacantBedsSchema>,
  deps: AllocationDeps = {},
): Promise<VacantBed[]> {
  const { propertyId } = vacantBedsSchema.parse(rawInput);
  authorizeProperty(ctx, "property.view", propertyId);
  const clock = deps.clock ?? systemClock;
  return withTenant(
    ctx,
    async (tx) => {
      const property = await loadProperty(tx, ctx, "property.view", propertyId);
      if (property.status !== "active") return [];
      const now = clock.now();
      const rows = await tx
        .select({
          bedId: beds.id,
          bedCode: beds.code,
          roomNumber: rooms.number,
          roomTypeId: roomTypes.id,
        })
        .from(beds)
        .innerJoin(rooms, eq(rooms.id, beds.roomId))
        .innerJoin(roomTypes, eq(roomTypes.id, rooms.roomTypeId))
        .where(
          and(
            eq(beds.propertyId, propertyId),
            eq(beds.condition, "ready"),
            isNull(beds.archivedAt),
          ),
        )
        .orderBy(asc(rooms.number), asc(beds.code));
      const taken = await staysByBed(
        tx,
        rows.map((row) => row.bedId),
        now,
      );
      const today = propertyDate(now, property.timezone);
      const rates = new Map<string, { monthly: number; deposit: number } | null>();
      for (const typeId of new Set(rows.map((row) => row.roomTypeId))) {
        const rate = await currentRateIn(tx, typeId, today);
        rates.set(typeId, rate ? { monthly: rate.monthlyPaise, deposit: rate.depositPaise } : null);
      }
      return rows
        .filter((row) => !taken.has(row.bedId))
        .sort(
          (a, b) =>
            a.roomNumber.localeCompare(b.roomNumber, "en", { numeric: true }) ||
            a.bedCode.localeCompare(b.bedCode, "en", { numeric: true }),
        )
        .map((row) => ({
          id: row.bedId,
          roomNumber: row.roomNumber,
          bedCode: row.bedCode,
          monthlyPaise: rates.get(row.roomTypeId)?.monthly ?? null,
          depositPaise: rates.get(row.roomTypeId)?.deposit ?? null,
        }));
    },
    deps.database ?? db(),
  );
}
