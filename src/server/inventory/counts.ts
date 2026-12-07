import "server-only";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { beds, properties } from "../db/schema";
import type { Transaction } from "../db/tenant";

export interface BedCount {
  /** Non-archived beds. */
  physical: number;
  /** `ready`, non-archived, in an active property. */
  sellable: number;
}

/**
 * Physical and sellable beds per property in one aggregate query (F2.4, doc 04 §4.2.2).
 * Archived beds count nowhere; properties without beds are present with zeros.
 */
export async function countBeds(
  tx: Transaction,
  propertyIds: readonly string[],
): Promise<Map<string, BedCount>> {
  const result = new Map<string, BedCount>(
    propertyIds.map((id) => [id, { physical: 0, sellable: 0 }]),
  );
  if (propertyIds.length === 0) return result;
  const rows = await tx
    .select({
      propertyId: beds.propertyId,
      physical: count(),
      sellable: count(
        sql`case when ${beds.condition} = 'ready' and ${properties.status} = 'active' then 1 end`,
      ),
    })
    .from(beds)
    .innerJoin(properties, eq(properties.id, beds.propertyId))
    .where(and(inArray(beds.propertyId, [...propertyIds]), isNull(beds.archivedAt)))
    .groupBy(beds.propertyId);
  for (const row of rows) {
    result.set(row.propertyId, { physical: row.physical, sellable: row.sellable });
  }
  return result;
}
