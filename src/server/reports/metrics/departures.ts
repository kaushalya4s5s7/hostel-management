import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/tenant";
import { countOf, inProperties, rowsOf, todayIn, type ScopedProperty } from "../common";

/*
 * Departures (F16.1, part 2): a checked-in active stay whose active notice has a computed exit date
 * before today + window days. An exit date before today is late (not exited yet) and still counts.
 * A hold never departs. Three readers of one definition: the tile, the page, the export.
 */

export interface DepartureRow {
  stayId: string;
  propertyId: string;
  propertyName: string;
  roomNumber: string;
  bedCode: string;
  residentId: string;
  residentName: string;
  /** The notice's computed exit date (`YYYY-MM-DD`). */
  exitDate: string;
  late: boolean;
}

export interface DeparturesMetric {
  count: number;
  late: number;
  windowDays: number;
}

function from(properties: readonly ScopedProperty[], now: Date, windowDays: number) {
  const today = todayIn(now, sql`p.timezone`);
  return sql`
      from notices n
      join stays s on s.id = n.stay_id and s.org_id = n.org_id
      join beds b on b.id = s.bed_id and b.org_id = s.org_id
      join rooms r on r.id = b.room_id and r.org_id = b.org_id
      join properties p on p.id = s.property_id and p.org_id = s.org_id
      join residents res on res.id = s.resident_id and res.org_id = s.org_id
     where ${inProperties(sql`s.property_id`, properties)}
       and n.status = 'active'
       and s.kind = 'stay' and s.status = 'active' and s.checked_in_at is not null
       and n.computed_exit_date < ${today} + ${windowDays}::int`;
}

export async function departuresMetric(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
): Promise<DeparturesMetric> {
  if (properties.length === 0) return { count: 0, late: 0, windowDays };
  const rows = await rowsOf<{ n: string; late: string }>(
    tx,
    sql`select count(*)::text as n,
               count(*) filter (where n.computed_exit_date < ${todayIn(now, sql`p.timezone`)})::text as late
        ${from(properties, now, windowDays)}`,
  );
  return { count: Number(rows[0]?.n ?? 0), late: Number(rows[0]?.late ?? 0), windowDays };
}

export async function departuresCount(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
): Promise<number> {
  if (properties.length === 0) return 0;
  return countOf(tx, sql`select count(*)::text as n ${from(properties, now, windowDays)}`);
}

/** Stable order: exit date, resident name, stay id. */
export async function departuresPage(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  windowDays: number,
  offset: number,
  limit: number,
): Promise<DepartureRow[]> {
  if (properties.length === 0) return [];
  const rows = await rowsOf<{
    stay_id: string;
    property_id: string;
    property_name: string;
    room_number: string;
    bed_code: string;
    resident_id: string;
    resident_name: string;
    exit_date: string;
    late: boolean;
  }>(
    tx,
    sql`
      select s.id as stay_id, p.id as property_id, p.name as property_name, r.number as room_number,
             b.code as bed_code, res.id as resident_id, res.full_name as resident_name,
             n.computed_exit_date::text as exit_date,
             n.computed_exit_date < ${todayIn(now, sql`p.timezone`)} as late
      ${from(properties, now, windowDays)}
      order by n.computed_exit_date, res.full_name, s.id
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
    exitDate: row.exit_date,
    late: row.late,
  }));
}
