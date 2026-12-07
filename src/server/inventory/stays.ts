import "server-only";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { stays } from "../db/schema";
import type { Transaction } from "../db/tenant";
import { systemClock } from "../adapters/clock";

/** What the board and the rules need to know about a bed's stay (spec "Occupancy board"). */
export interface BedStay {
  bedId: string;
  /** A live hold or an expected arrival is reserved; a checked-in stay is occupied. */
  kind: "reserved" | "occupied";
}

/** The rows that count at `now`: active stays, and holds that haven't expired (F3.1). */
function liveAt(now: Date) {
  return and(eq(stays.status, "active"), or(eq(stays.kind, "stay"), gt(stays.holdExpiresAt, now)));
}

/**
 * The one place stays are read for inventory (spec "Stays"): the board, `setBedCondition`,
 * `archiveBed` and `archiveProperty` all go through it. One query for all the bed ids, however
 * many there are. A hold whose `hold_expires_at` is at or before `now` is nothing, even before
 * a write marks it expired (lazy expiry, ADR-007); an expected arrival is reserved; a checked-in
 * stay is occupied (occupied wins if a bed somehow had both).
 */
export async function staysByBed(
  tx: Transaction,
  bedIds: readonly string[],
  now: Date = systemClock.now(),
): Promise<Map<string, BedStay>> {
  const result = new Map<string, BedStay>();
  if (bedIds.length === 0) return result;
  const rows = await tx
    .select({ bedId: stays.bedId, kind: stays.kind, checkedInAt: stays.checkedInAt })
    .from(stays)
    .where(and(inArray(stays.bedId, [...bedIds]), liveAt(now)));
  for (const row of rows) {
    const kind = row.kind === "stay" && row.checkedInAt !== null ? "occupied" : "reserved";
    if (result.get(row.bedId)?.kind === "occupied") continue;
    result.set(row.bedId, { bedId: row.bedId, kind });
  }
  return result;
}

/** Whether any bed of the property has a live hold or an active stay (`HAS_ACTIVE_STAYS`). */
export async function propertyHasActiveStays(
  tx: Transaction,
  propertyId: string,
  now: Date = systemClock.now(),
): Promise<boolean> {
  const rows = await tx
    .select({ id: stays.id })
    .from(stays)
    .where(and(eq(stays.propertyId, propertyId), liveAt(now)))
    .limit(1);
  return rows.length > 0;
}

/** Re-exported for the allocation module's own queries: the same definition of "live". */
export { liveAt as liveStayCondition };
