import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/tenant";
import { countOf, inProperties, rowsOf, todayIn, type ScopedProperty } from "../common";

/*
 * Expected arrivals (F16.1): an active stay that is not checked in yet, starting before
 * today + window days (today included). A start date before today is late and still counts. A
 * hold is never an arrival. Three readers of one definition: the tile, the page, the export.
 */

export interface ArrivalRow {
  stayId: string;
  propertyId: string;
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  residentId: string;
  residentName: string;
  /** The first day of the stay (`YYYY-MM-DD`). */
  startDate: string;
  late: boolean;
}

export interface ArrivalsMetric {
  count: number;
  late: number;
  /** The window the count used, in days. */
  windowDays: number;
}

function from(properties: readonly ScopedProperty[], now: Date, windowDays: number) {
  const today = todayIn(now, sql`p.timezone`);
  return sql`
      from stays s
      join beds b on b.id = s.bed_id and b.org_id = s.org_id
      join rooms r on r.id = b.room_id and r.org_id = b.org_id
      join properties p on p.id = s.property_id and p.org_id = s.org_id
      join residents res on res.id = s.resident_id and res.org_id = s.org_id
     where ${inProperties(sql`s.property_id`, properties)}
       and s.kind = 'stay' and s.status = 'active' and s.checked_in_at is null
       and lower(s.period) < ${today} + ${windowDays}::int`;
}

export async function arrivalsMetric(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
): Promise<ArrivalsMetric> {
  if (properties.length === 0) return { count: 0, late: 0, windowDays };
  const rows = await rowsOf<{ n: string; late: string }>(
    tx,
    sql`select count(*)::text as n,
               count(*) filter (where lower(s.period) < ${todayIn(now, sql`p.timezone`)})::text as late
        ${from(properties, now, windowDays)}`,
  );
  return { count: Number(rows[0]?.n ?? 0), late: Number(rows[0]?.late ?? 0), windowDays };
}

export async function arrivalsCount(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
): Promise<number> {
  if (properties.length === 0) return 0;
  return countOf(tx, sql`select count(*)::text as n ${from(properties, now, windowDays)}`);
}

/** Stable order: start date, resident name, id. */
export async function arrivalsPage(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
  offset: number,
  limit: number,
): Promise<ArrivalRow[]> {
  if (properties.length === 0) return [];
  const rows = await rowsOf<{
    stay_id: string;
    property_id: string;
    property_name: string;
    room_number: string;
    bed_code: string;
    resident_id: string;
    resident_name: string;
    start_date: string;
    late: boolean;
  }>(
    tx,
    sql`
      select s.id as stay_id, p.id as property_id, p.name as property_name, r.number as room_number,
             b.code as bed_code, res.id as resident_id, res.full_name as resident_name,
             lower(s.period)::text as start_date,
             lower(s.period) < ${todayIn(now, sql`p.timezone`)} as late
      ${from(properties, now, windowDays)}
      order by lower(s.period), res.full_name, s.id
      limit ${limit} offset ${offset}`,
  );
  return rows.map((row) => ({
    stayId: row.stay_id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    roomNumber: row.room_number,
    bedCode: row.bed_code,
    residentId: row.resident_id,
    residentName: row.resident_name,
    startDate: row.start_date,
    late: row.late,
  }));
}
