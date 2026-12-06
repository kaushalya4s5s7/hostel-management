import type { Client } from "pg";

/** The one policy every tenant table must have, exactly as Postgres prints it (ADR-005). */
const TENANT_PREDICATE = "(org_id = app_current_org())";

/**
 * Tables in `schema` that have an `org_id` column but are not fully protected (ADR-005):
 * RLS enabled **and** forced, and exactly one policy, `tenant_isolation`, permissive, for all
 * commands and roles, whose USING and WITH CHECK are both the tenant predicate. Any other
 * policy is a failure too: permissive policies are OR-ed, so an extra `USING (true)` opens the
 * table. Returns `schema.table` names, sorted; empty means every tenant table is covered.
 */
export async function tablesMissingRls(client: Client, schema = "public"): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `with tenant_tables as (
       select c.oid, n.nspname || '.' || c.relname as name, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1
          and c.relkind in ('r', 'p')
          and exists (select 1 from pg_attribute a
                       where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
     )
     select t.name
       from tenant_tables t
      where not t.relrowsecurity
         or not t.relforcerowsecurity
         or (select count(*) from pg_policy p where p.polrelid = t.oid) <> 1
         or not exists (
              select 1 from pg_policy p
               where p.polrelid = t.oid
                 and p.polname = 'tenant_isolation'
                 and p.polpermissive
                 and p.polcmd = '*'
                 and p.polroles = '{0}'
                 and pg_get_expr(p.polqual, p.polrelid) = $2
                 and pg_get_expr(p.polwithcheck, p.polrelid) = $2)
      order by 1`,
    [schema, TENANT_PREDICATE],
  );
  return rows.map((row) => row.name);
}
