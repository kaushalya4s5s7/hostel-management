/* eslint-disable @typescript-eslint/no-unused-vars -- stubs until feature 4 adds stays */
import "server-only";
import type { Transaction } from "../db/tenant";

/** What the board and the rules need to know about a bed's stay (feature 4 fills it in). */
export interface BedStay {
  bedId: string;
  /** `hold` and expected arrivals show as reserved, checked-in stays as occupied. */
  kind: "reserved" | "occupied";
}

/**
 * The one place stays are read for inventory (spec "Stays"). Until feature 4 adds the `stays`
 * table nothing is occupied or reserved, so this returns nothing; the board, `setBedCondition`,
 * `archiveBed` and `archiveProperty` all go through it, so feature 4 changes only this file.
 */
export async function staysByBed(
  _tx: Transaction,
  _bedIds: readonly string[],
): Promise<Map<string, BedStay>> {
  return new Map();
}

/** Whether any bed of the property has an active or held stay (`HAS_ACTIVE_STAYS`). */
export async function propertyHasActiveStays(
  _tx: Transaction,
  _propertyId: string,
): Promise<boolean> {
  return false;
}
