import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/tenant";
import { countBeds } from "../../inventory/counts";
import { countOf, inProperties, rowsOf, type ScopedProperty } from "../common";

/*
 * Occupancy (F16.1): beds with an occupied stay. One definition, read three ways: the tile's
 * count, a drill-down page and (ticket 04) the export, so the numbers can't disagree (F16 AC).
 */

export interface OccupancyRow {
  stayId: string;
  propertyId: string;
  propertyName: string;
  roomNumber: string;
  bedId: string;
  bedCode: string;
  residentId: string;
  residentName: string;
  /** The check-in date in the property's time zone (`YYYY-MM-DD`). */
  checkedInOn: string;
}

export interface OccupancyMetric {
  occupied: number;
  /** Non-archived beds of the counted properties. */
  physical: number;
  /** Occupied ÷ physical as a percentage with one decimal (0 with no beds). */
  ratePercent: number;
}

/** A checked-in, active stay of kind `stay` on a non-archived bed of a counted property. */
function from(properties: readonly ScopedProperty[]) {
  return sql`
      from stays s
      join beds b on b.id = s.bed_id and b.org_id = s.org_id
      join rooms r on r.id = b.room_id and r.org_id = b.org_id
      join properties p on p.id = s.property_id and p.org_id = s.org_id
      join residents res on res.id = s.resident_id and res.org_id = s.org_id
     where ${inProperties(sql`s.property_id`, properties)}
       and s.kind = 'stay' and s.status = 'active' and s.checked_in_at is not null
       and b.archived_at is null`;
}

export function percentOf(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part * 1000) / whole) / 10;
}

export async function occupancyCount(
  tx: Transaction,
  properties: readonly ScopedProperty[],
): Promise<number> {
  if (properties.length === 0) return 0;
  return countOf(tx, sql`select count(*)::text as n ${from(properties)}`);
}

export async function occupancyMetric(
  tx: Transaction,
  properties: readonly ScopedProperty[],
): Promise<OccupancyMetric> {
  const occupied = await occupancyCount(tx, properties);
  const beds = await countBeds(
    tx,
    properties.map((property) => property.id),
  );
  const physical = [...beds.values()].reduce((sum, bed) => sum + bed.physical, 0);
  return { occupied, physical, ratePercent: percentOf(occupied, physical) };
}

/** Stable order: property code, room number, bed code, id. */
export async function occupancyPage(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  offset: number,
  limit: number,
): Promise<OccupancyRow[]> {
  if (properties.length === 0) return [];
  const rows = await rowsOf<{
    stay_id: string;
    property_id: string;
    property_name: string;
    room_number: string;
    bed_id: string;
    bed_code: string;
    resident_id: string;
    resident_name: string;
    checked_in_on: string;
  }>(
    tx,
    sql`
      select s.id as stay_id, p.id as property_id, p.name as property_name, r.number as room_number,
             b.id as bed_id, b.code as bed_code, res.id as resident_id,
             res.full_name as resident_name,
             (s.checked_in_at at time zone p.timezone)::date::text as checked_in_on
      ${from(properties)}
      order by p.code, r.number, b.code, s.id
      limit ${limit} offset ${offset}`,
  );
  return rows.map((row) => ({
    stayId: row.stay_id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    roomNumber: row.room_number,
    bedId: row.bed_id,
    bedCode: row.bed_code,
    residentId: row.resident_id,
    residentName: row.resident_name,
    checkedInOn: row.checked_in_on,
  }));
}
