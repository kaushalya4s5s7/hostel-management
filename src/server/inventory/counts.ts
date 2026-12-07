import "server-only";
import type { Transaction } from "../db/tenant";

export interface BedCount {
  /** Non-archived beds. */
  physical: number;
  /** `ready`, non-archived, in an active property. */
  sellable: number;
}

/**
 * Physical and sellable beds per property in one aggregate query (F2.4, doc 04 §4.2.2).
 * Properties without beds are present with zeros. Ticket 03 reads the `beds` table here;
 * until then no bed exists.
 */
export async function countBeds(
  _tx: Transaction,
  propertyIds: readonly string[],
): Promise<Map<string, BedCount>> {
  return new Map(propertyIds.map((id) => [id, { physical: 0, sellable: 0 }]));
}
