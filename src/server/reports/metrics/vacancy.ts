import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/tenant";
import { countBeds } from "../../inventory/counts";
import { liveStayCondition } from "../../inventory/stays";
import { countOf, inProperties, rowsOf, todayIn, type ScopedProperty } from "../common";

/*
 * Sellable vacancy (F16.1, F2.4): `ready`, non-archived beds of active properties with no active
 * stay and no live hold: exactly the board's Vacant state and `listVacantBeds`, through the same
 * `liveStayCondition`. Maintenance, cleaning and blocked beds never count.
 */

export interface VacancyRow {
  bedId: string;
  propertyId: string;
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  roomTypeName: string;
  /** The room type's current monthly rate in paise; null before its first rate card. */
  monthlyPaise: number | null;
}

export interface VacancyMetric {
  vacant: number;
  /** `ready`, non-archived beds of the counted properties. */
  sellable: number;
}

function from(properties: readonly ScopedProperty[], now: Date) {
  return sql`
      from beds b
      join rooms r on r.id = b.room_id and r.org_id = b.org_id
      join room_types rt on rt.id = r.room_type_id and rt.org_id = r.org_id
      join properties p on p.id = b.property_id and p.org_id = b.org_id
     where ${inProperties(sql`b.property_id`, properties)}
       and b.condition = 'ready' and b.archived_at is null
       and not exists (select 1 from stays where stays.bed_id = b.id and stays.org_id = b.org_id
                          and ${liveStayCondition(now)})`;
}

export async function vacancyCount(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
): Promise<number> {
  if (properties.length === 0) return 0;
  return countOf(tx, sql`select count(*)::text as n ${from(properties, now)}`);
}

export async function vacancyMetric(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
): Promise<VacancyMetric> {
  const vacant = await vacancyCount(tx, properties, now);
  const beds = await countBeds(
    tx,
    properties.map((property) => property.id),
  );
  const sellable = [...beds.values()].reduce((sum, bed) => sum + bed.sellable, 0);
  return { vacant, sellable };
}

/** Stable order: property code, room number, bed code, id. */
export async function vacancyPage(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  offset: number,
  limit: number,
): Promise<VacancyRow[]> {
  if (properties.length === 0) return [];
  const rows = await rowsOf<{
    bed_id: string;
    property_id: string;
    property_name: string;
    room_number: string;
    bed_code: string;
    room_type_name: string;
    monthly_paise: string | null;
  }>(
    tx,
    sql`
      select b.id as bed_id, p.id as property_id, p.name as property_name, r.number as room_number,
             b.code as bed_code, rt.name as room_type_name,
             (select rc.monthly_paise::text from rate_cards rc
               where rc.room_type_id = rt.id and rc.org_id = rt.org_id
                 and rc.effective_from <= ${todayIn(now, sql`p.timezone`)}
               order by rc.effective_from desc limit 1) as monthly_paise
      ${from(properties, now)}
      order by p.code, r.number, b.code, b.id
      limit ${limit} offset ${offset}`,
  );
  return rows.map((row) => ({
    bedId: row.bed_id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    roomNumber: row.room_number,
    bedCode: row.bed_code,
    roomTypeName: row.room_type_name,
    monthlyPaise: row.monthly_paise === null ? null : Number(row.monthly_paise),
  }));
}
