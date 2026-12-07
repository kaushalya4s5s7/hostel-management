import "server-only";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/tenant";
import { countOf, inProperties, rowsOf, todayIn, type ScopedProperty } from "../common";

/*
 * Open tickets (F16.1): `open`, `assigned`, `in_progress` and `reopened`; `resolved` and `closed`
 * are done. Optional `priority` filter applies to the count and the list alike.
 */

export const OPEN_TICKET_STATUSES = ["open", "assigned", "in_progress", "reopened"] as const;
export const TICKET_PRIORITIES = ["emergency", "high", "normal", "low"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export interface TicketRow {
  ticketId: string;
  propertyId: string;
  propertyName: string;
  title: string;
  priority: TicketPriority;
  status: (typeof OPEN_TICKET_STATUSES)[number];
  assigneeName: string | null;
  /** The day it was opened in the property's time zone (`YYYY-MM-DD`). */
  openedOn: string;
  ageDays: number;
}

export interface TicketsMetric {
  count: number;
  emergency: number;
}

function from(
  properties: readonly ScopedProperty[],
  filters: { priority?: TicketPriority | undefined },
) {
  return sql`
      from tickets t
      join properties p on p.id = t.property_id and p.org_id = t.org_id
      left join memberships m on m.id = t.assignee_membership_id and m.org_id = t.org_id
      left join "user" u on u.id = m.user_id
     where ${inProperties(sql`t.property_id`, properties)}
       and t.status in ('open', 'assigned', 'in_progress', 'reopened')
       and ${filters.priority ? sql`t.priority = ${filters.priority}` : sql`true`}`;
}

export async function ticketsMetric(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  filters: { priority?: TicketPriority | undefined } = {},
): Promise<TicketsMetric> {
  if (properties.length === 0) return { count: 0, emergency: 0 };
  const rows = await rowsOf<{ n: string; emergency: string }>(
    tx,
    sql`select count(*)::text as n,
               count(*) filter (where t.priority = 'emergency')::text as emergency
        ${from(properties, filters)}`,
  );
  return { count: Number(rows[0]?.n ?? 0), emergency: Number(rows[0]?.emergency ?? 0) };
}

export async function ticketsCount(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  filters: { priority?: TicketPriority | undefined } = {},
): Promise<number> {
  if (properties.length === 0) return 0;
  return countOf(tx, sql`select count(*)::text as n ${from(properties, filters)}`);
}

/** Stable order: priority (emergency to low), oldest first, id. */
export async function ticketsPage(
  tx: Transaction,
  properties: readonly ScopedProperty[],
  now: Date,
  filters: { priority?: TicketPriority | undefined },
  offset: number,
  limit: number,
): Promise<TicketRow[]> {
  if (properties.length === 0) return [];
  const opened = sql`(t.created_at at time zone p.timezone)::date`;
  const rows = await rowsOf<{
    ticket_id: string;
    property_id: string;
    property_name: string;
    title: string;
    priority: TicketPriority;
    status: TicketRow["status"];
    assignee_name: string | null;
    opened_on: string;
    age_days: number;
  }>(
    tx,
    sql`
      select t.id as ticket_id, p.id as property_id, p.name as property_name, t.title,
             t.priority, t.status, u.name as assignee_name, ${opened}::text as opened_on,
             (${todayIn(now, sql`p.timezone`)} - ${opened})::int as age_days
      ${from(properties, filters)}
      order by case t.priority when 'emergency' then 0 when 'high' then 1 when 'normal' then 2
                               else 3 end,
               t.created_at, t.id
      limit ${limit} offset ${offset}`,
  );
  return rows.map((row) => ({
    ticketId: row.ticket_id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    title: row.title,
    priority: row.priority,
    status: row.status,
    assigneeName: row.assignee_name,
    openedOn: row.opened_on,
    ageDays: row.age_days,
  }));
}
