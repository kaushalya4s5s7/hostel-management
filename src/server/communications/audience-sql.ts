import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { OrgRole } from "@/lib/roles";
import type { Transaction } from "../db/tenant";

/*
 * The audience of an announcement as SQL (spec F13.1, A90): staff by role and property-scope
 * overlap, residents by portal account, status and property, one row per distinct user. Kept free
 * of request-time imports so the demo seed script can use it.
 */

export type AudienceInput = { propertyIds: readonly string[]; roles: readonly OrgRole[] };

const list = (values: readonly string[]): SQL =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

/** The resident statuses that receive announcements: `checked_out` has restricted access (F15.2). */
export const RESIDENT_STATUSES = sql`('prospect', 'active', 'notice')`;

/** A resident's property: that of their active stay, else their preferred property (A90). */
export const RESIDENT_PROPERTY = sql`coalesce(
  (select s.property_id from stays s
    where s.org_id = r.org_id and s.resident_id = r.id and s.kind = 'stay' and s.status = 'active'
    limit 1),
  r.preferred_property_id)`;

/**
 * `select user_id, is_staff` for the audience, one row per distinct user. Property ids are
 * validated uuids; roles are the closed list. A user matching as staff and as a resident is one
 * row with `is_staff` true.
 */
export function audienceSql(
  orgId: string,
  propertyIds: readonly string[],
  roles: readonly OrgRole[],
) {
  const properties = sql.join(
    propertyIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const staffRoles = roles.filter((role) => role !== "resident");
  const staff =
    staffRoles.length === 0
      ? sql`select null::text as user_id, true as is_staff where false`
      : sql`select m.user_id, true as is_staff
              from memberships m
             where m.org_id = ${orgId}::uuid and m.status = 'active'
               and m.role in (${list(staffRoles)})
               and (m.all_properties or exists (
                     select 1 from membership_properties mp
                      where mp.org_id = m.org_id and mp.membership_id = m.id
                        and mp.property_id in (${properties})))`;
  const residents = roles.includes("resident")
    ? sql`select r.user_id, false as is_staff
            from residents r
            join memberships m on m.org_id = r.org_id and m.user_id = r.user_id
                              and m.role = 'resident' and m.status = 'active'
           where r.org_id = ${orgId}::uuid and r.user_id is not null
             and r.status in ${RESIDENT_STATUSES}
             and ${RESIDENT_PROPERTY} in (${properties})`
    : sql`select null::text as user_id, false as is_staff where false`;
  return sql`select user_id, bool_or(is_staff) as is_staff
               from (${staff} union all ${residents}) matched
              group by user_id`;
}

export interface AudienceCounts {
  staff: number;
  residents: number;
  total: number;
}

/** Counts of the audience: staff, residents (not also staff) and the distinct total. */
export async function countAudience(
  tx: Transaction,
  orgId: string,
  input: AudienceInput,
): Promise<AudienceCounts> {
  const { rows } = await tx.execute<{ staff: number; residents: number }>(
    sql`select count(*) filter (where is_staff)::int as staff,
               count(*) filter (where not is_staff)::int as residents
          from (${audienceSql(orgId, input.propertyIds, input.roles)}) audience`,
  );
  const staff = rows[0]?.staff ?? 0;
  const residents = rows[0]?.residents ?? 0;
  return { staff, residents, total: staff + residents };
}
