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
  // track B (subscriptions-and-support): a member reads their organisation's subscription so
  // getCtx can fold it into its one membership query.
  subscriptions: `((app_current_org() IS NULL) AND (EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.org_id = subscriptions.org_id) AND (m.user_id = app_current_user())))))`,
  // track B: a platform operator reads their own support access grants, so getCtx can find an
  // active one for the organisation in its membership query.
  support_access_grants:
    "((app_current_org() IS NULL) AND (operator_user_id = app_current_user()))",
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

/**
 * The helper functions every tenant and own-row predicate calls, pinned exactly (ADR-005,
 * `drizzle/0004`, `drizzle/0010`): a `CREATE OR REPLACE` that widens one (say, `SELECT
 * NULL::uuid`, or `SECURITY DEFINER`) would open every table without touching a policy, so the
 * policy check alone can't see it. Bodies are compared with whitespace collapsed.
 */
export const RLS_HELPERS: Record<string, { body: string; returns: string }> = {
  app_current_org: {
    body: "SELECT NULLIF(pg_catalog.current_setting('app.org_id', true), '')::pg_catalog.uuid",
    returns: "uuid",
  },
  app_current_user: {
    body: "SELECT NULLIF(pg_catalog.current_setting('app.user_id', true), '')",
    returns: "text",
  },
};

/**
 * RLS helper functions in `schema` that are missing, overloaded, or not exactly as pinned:
 * language SQL, no arguments, the pinned return type and body, STABLE, PARALLEL SAFE, SECURITY
 * INVOKER, no SET clause, not STRICT. Returns `schema.function` names, sorted; empty means all
 * are as pinned.
 */
export async function rlsHelpersNotPinned(
  client: Client,
  schema = "public",
  helpers: Record<string, { body: string; returns: string }> = RLS_HELPERS,
): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `with expected as (
       select key as proname, value ->> 'body' as body, value ->> 'returns' as returns
         from jsonb_each($2::jsonb)
     )
     select $1 || '.' || e.proname as name
       from expected e
      where (
              select count(*) from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = $1 and p.proname = e.proname
            ) <> 1
         or not exists (
              select 1 from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                join pg_language l on l.oid = p.prolang
               where n.nspname = $1
                 and p.proname = e.proname
                 and l.lanname = 'sql'
                 and p.pronargs = 0
                 and pg_get_function_result(p.oid) = e.returns
                 and btrim(regexp_replace(p.prosrc, '\\s+', ' ', 'g')) = e.body
                 and p.provolatile = 's'
                 and p.proparallel = 's'
                 and not p.prosecdef
                 and not p.proisstrict
                 and p.proconfig is null
                 and p.prokind = 'f')
      order by 1`,
    [schema, JSON.stringify(helpers)],
  );
  return rows.map((row) => row.name);
}
