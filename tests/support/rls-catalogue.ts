import type { Client } from "pg";

/**
 * Tables in `schema` that have an `org_id` column but are not fully protected: RLS must be
 * enabled **and** forced (so even the owner is filtered) and at least one policy must exist
 * (ADR-005). Returns `schema.table` names, sorted; empty means every tenant table is covered.
 */
export async function tablesMissingRls(client: Client, schema = "public"): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `select n.nspname || '.' || c.relname as name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
        and c.relkind in ('r', 'p')
        and exists (select 1 from pg_attribute a
                     where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
        and (not c.relrowsecurity
             or not c.relforcerowsecurity
             or not exists (select 1 from pg_policy p where p.polrelid = c.oid))
      order by 1`,
    [schema],
  );
  return rows.map((row) => row.name);
}
