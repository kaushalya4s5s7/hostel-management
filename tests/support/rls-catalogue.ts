import type { Client } from "pg";

/** The one policy every tenant table must have, exactly as Postgres prints it (ADR-005). */
const TENANT_PREDICATE = "(org_id = app_current_org())";

/**
 * The only other policy a tenant table may have (ADR-005 amendment, identity-and-access-04):
 * `own_memberships`, read-only, letting a user read their own access rows across organisations
 * while no organisation is set (withUser()). Keyed by table name; the predicate is pinned
 * exactly as Postgres prints it, so any widening of it fails the check.
 */
export const OWN_ROW_POLICIES: Record<string, string> = {
  memberships: "((app_current_org() IS NULL) AND (user_id = app_current_user()))",
  membership_properties: `((app_current_org() IS NULL) AND (EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.id = membership_properties.membership_id) AND (m.org_id = membership_properties.org_id) AND (m.user_id = app_current_user())))))`,
};

/**
 * Tables in `schema` that have an `org_id` column but are not fully protected (ADR-005):
 * RLS enabled **and** forced, and the policy `tenant_isolation`, permissive, for all commands
 * and roles, whose USING and WITH CHECK are both the tenant predicate. Any other policy is a
 * failure too (permissive policies are OR-ed, so an extra `USING (true)` opens the table),
 * except an `own_memberships` policy that is exactly the one `ownRowPolicies` pins for that
 * table: permissive, SELECT only, all roles, no WITH CHECK. Returns `schema.table` names,
 * sorted; empty means every tenant table is covered.
 */
export async function tablesMissingRls(
  client: Client,
  schema = "public",
  ownRowPolicies: Record<string, string> = OWN_ROW_POLICIES,
): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `with tenant_tables as (
       select c.oid, c.relname, n.nspname || '.' || c.relname as name,
              c.relrowsecurity, c.relforcerowsecurity
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1
          and c.relkind in ('r', 'p')
          and exists (select 1 from pg_attribute a
                       where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
     ),
     allowed as (select key as relname, value as predicate from jsonb_each_text($3::jsonb))
     select t.name
       from tenant_tables t
      where not t.relrowsecurity
         or not t.relforcerowsecurity
         or not exists (
              select 1 from pg_policy p
               where p.polrelid = t.oid
                 and p.polname = 'tenant_isolation'
                 and p.polpermissive
                 and p.polcmd = '*'
                 and p.polroles = '{0}'
                 and pg_get_expr(p.polqual, p.polrelid) = $2
                 and pg_get_expr(p.polwithcheck, p.polrelid) = $2)
         or exists (
              select 1 from pg_policy p
               where p.polrelid = t.oid
                 and p.polname <> 'tenant_isolation'
                 -- IS NOT TRUE: a table with no pinned predicate compares to NULL.
                 and (
                   p.polname = 'own_memberships'
                   and p.polpermissive
                   and p.polcmd = 'r'
                   and p.polroles = '{0}'
                   and p.polwithcheck is null
                   and pg_get_expr(p.polqual, p.polrelid)
                       = (select a.predicate from allowed a where a.relname = t.relname)
                 ) is not true)
      order by 1`,
    [schema, TENANT_PREDICATE, JSON.stringify(ownRowPolicies)],
  );
  return rows.map((row) => row.name);
}
