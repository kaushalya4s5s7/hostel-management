import type { Client } from "pg";
import type { ExportEntry, ExportExcluded } from "@/server/export/types";

/**
 * The export coverage check (spec subscriptions-part-2, AC1), modelled on `rls-catalogue.ts`:
 * reads `pg_catalog` as administrator and returns a sorted list of problems, one per line,
 * empty when every tenant table and column is classified. A feature that adds a table with
 * `org_id`, or a column to a registered table, fails here until its module's `export.ts` says
 * whether it is exported and what purge does with it.
 */
export async function tablesMissingFromRegistry(
  client: Client,
  schema: string,
  registry: readonly ExportEntry[],
  excluded: ExportExcluded,
): Promise<string[]> {
  const problems: string[] = [];

  const { rows: columnRows } = await client.query<{ table: string; column: string }>(
    `select c.relname as "table", a.attname as "column"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = $1 and c.relkind in ('r', 'p')`,
    [schema],
  );
  const columnsOf = new Map<string, Set<string>>();
  for (const row of columnRows) {
    if (!columnsOf.has(row.table)) columnsOf.set(row.table, new Set());
    columnsOf.get(row.table)!.add(row.column);
  }
  const tenantTables = [...columnsOf.entries()]
    .filter(([, columns]) => columns.has("org_id"))
    .map(([table]) => table);

  // Column sets of each table's unique, non-partial indexes (primary key included).
  const { rows: uniqueRows } = await client.query<{ table: string; columns: string[] }>(
    `select c.relname as "table",
            array(select a.attname::text from unnest(i.indkey) with ordinality k(attnum, ord)
                    join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
                   order by k.ord) as columns
       from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and i.indisunique and i.indpred is null and i.indexprs is null`,
    [schema],
  );
  const uniqueSets = new Map<string, string[][]>();
  for (const row of uniqueRows) {
    if (!uniqueSets.has(row.table)) uniqueSets.set(row.table, []);
    uniqueSets.get(row.table)!.push(row.columns);
  }

  const registeredTables = new Map<string, number>();
  const files = new Map<string, number>();
  for (const entry of registry) {
    files.set(entry.file, (files.get(entry.file) ?? 0) + 1);
    if (entry.table)
      registeredTables.set(entry.table, (registeredTables.get(entry.table) ?? 0) + 1);
  }
  for (const [file, n] of files) {
    if (n > 1) problems.push(`${file}: file name used by ${n} entries`);
    if (!file.endsWith(".csv")) problems.push(`${file}: file name must end in .csv`);
  }

  // 1. Every tenant table is registered or excluded with a reason.
  for (const table of tenantTables) {
    const registered = registeredTables.has(table);
    const reason = excluded[table];
    if (registered && reason !== undefined) {
      problems.push(`${schema}.${table}: both registered and excluded`);
    } else if (!registered && reason === undefined) {
      problems.push(`${schema}.${table}: tenant table is neither registered nor excluded`);
    } else if (!registered && reason !== undefined && reason.trim() === "") {
      problems.push(`${schema}.${table}: excluded without a reason`);
    }
  }
  for (const [table, n] of registeredTables) {
    if (n > 1) problems.push(`${schema}.${table}: registered ${n} times`);
  }
  for (const table of Object.keys(excluded)) {
    if (!columnsOf.has(table)) problems.push(`${schema}.${table}: excluded table does not exist`);
  }

  // 2. Every entry is consistent with the catalogue.
  for (const entry of registry) {
    const label = entry.table ? `${schema}.${entry.table}` : entry.file;
    const known = entry.table ? columnsOf.get(entry.table) : undefined;
    if (entry.table && !known) {
      problems.push(`${label}: registered table does not exist`);
      continue;
    }
    const exported = new Set<string>();
    for (const column of entry.columns) {
      if (exported.has(column)) problems.push(`${label}.${column}: listed twice in columns`);
      exported.add(column);
      if (known && !known.has(column)) problems.push(`${label}.${column}: column does not exist`);
    }
    if (entry.columns.length === 0) problems.push(`${label}: no columns`);
    const omitted = new Set<string>();
    for (const [column, reason] of Object.entries(entry.omit)) {
      omitted.add(column);
      if (exported.has(column)) problems.push(`${label}.${column}: both exported and omitted`);
      if (known && !known.has(column)) problems.push(`${label}.${column}: column does not exist`);
      if (reason.trim() === "") problems.push(`${label}.${column}: omitted without a reason`);
    }
    if (known) {
      for (const column of known) {
        if (!exported.has(column) && !omitted.has(column)) {
          problems.push(`${label}.${column}: column is neither exported nor omitted`);
        }
      }
    }
    for (const column of entry.orderBy) {
      if (!exported.has(column) && !omitted.has(column)) {
        problems.push(`${label}.${column}: order column is not a column of the entry`);
      }
    }
    if (entry.orderBy.length === 0) problems.push(`${label}: no order`);
    if (entry.table) {
      const keys = uniqueSets.get(entry.table) ?? [];
      const order = [...entry.orderBy].sort().join(",");
      if (!keys.some((key) => [...key].sort().join(",") === order)) {
        problems.push(`${label}: order (${entry.orderBy.join(", ")}) is not a unique key`);
      }
    }
    for (const column of entry.personal) {
      if (!exported.has(column) && !omitted.has(column)) {
        problems.push(`${label}.${column}: personal column is not a column of the entry`);
      }
    }
    if (entry.purge.kind === "retain") {
      if (entry.purge.reason.trim() === "") problems.push(`${label}: retain rule without a reason`);
    } else {
      const set = entry.purge.set;
      for (const column of entry.personal) {
        if (!(column in set))
          problems.push(`${label}.${column}: personal column has no replacement`);
      }
      for (const column of Object.keys(set)) {
        if (!entry.personal.includes(column)) {
          problems.push(`${label}.${column}: replacement for a column not marked personal`);
        }
        if (known && !known.has(column)) problems.push(`${label}.${column}: column does not exist`);
      }
    }
  }

  return problems.sort();
}
