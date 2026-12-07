import "server-only";
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { Zip, ZipDeflate } from "fflate";
import { CSV_BOM, csvRow } from "@/lib/csv";
import type { Clock } from "../adapters/clock";
import type { Transaction } from "../db/tenant";
import type { ObjectWriter } from "../files/types";
import { EXPORT_REGISTRY } from "./registry";
import type { ExportEntry } from "./types";

/*
 * The organisation archive (spec subscriptions-part-2, F17.2): `manifest.json` and one CSV per
 * registry entry, streamed into a zip and on to storage. Reads run in the caller's transaction
 * (the service opens it read-only at REPEATABLE READ, so the archive is one consistent
 * snapshot), in keyset pages, so memory stays bounded by one page and one zip chunk.
 * `generateOrgExport` in the service calls this; a job handler can call it unchanged (TD100).
 */

export const PAGE_ROWS = 5000;
export const ARCHIVE_FORMAT_VERSION = 1;

/** The budget ran out between two pages (`failed` / `timeout`). */
export class ExportTimeout extends Error {
  override name = "ExportTimeout";
  constructor() {
    super("The export ran out of time.");
  }
}

export interface ArchiveMeta {
  orgName: string;
  orgSlug: string;
  /** The requesting user's id. */
  requestedBy: string;
  generatedAt: Date;
}

export interface ArchiveOptions {
  meta: ArchiveMeta;
  budgetMs: number;
  clock: Clock;
  /** For tests: a smaller page makes paging observable. */
  pageRows?: number;
  /** For tests of a later feature's tables; the real registry by default. */
  registry?: readonly ExportEntry[];
}

export interface ArchiveResult {
  /** Rows written per file name. */
  rowCounts: Record<string, number>;
  sizeBytes: number;
  sha256: string;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENTIFIER.test(name)) throw new Error(`export registry: bad identifier "${name}"`);
  return `"${name}"`;
};
const raw = (text: string): SQL => sql.raw(text);

/** The SQL type of every column of the registered tables (so timestamps are read as ISO text). */
async function columnTypes(
  tx: Transaction,
  registry: readonly ExportEntry[],
): Promise<Map<string, string>> {
  const tables = registry.flatMap((entry) => (entry.table ? [entry.table] : []));
  const types = new Map<string, string>();
  if (tables.length === 0) return types;
  const { rows } = await tx.execute<{ table: string; column: string; type: string }>(
    sql`select c.relname as "table", a.attname as "column",
               format_type(a.atttypid, a.atttypmod) as "type"
          from pg_attribute a
          join pg_class c on c.oid = a.attrelid
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped
           and c.relname in (${sql.join(
             tables.map((table) => sql`${table}`),
             sql`, `,
           )})`,
  );
  for (const row of rows) types.set(`${row.table}.${row.column}`, row.type);
  return types;
}

/** A column as the text the CSV should hold: ISO 8601 UTC timestamps, `YYYY-MM-DD` dates. */
function columnExpression(entry: ExportEntry, column: string, types: Map<string, string>): string {
  const type = entry.table ? types.get(`${entry.table}.${column}`) : undefined;
  const ref = `t.${quote(column)}`;
  if (type === "timestamp with time zone") {
    return `to_char(${ref} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }
  if (type === "timestamp without time zone") {
    return `to_char(${ref}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }
  if (type === "date") return `to_char(${ref}, 'YYYY-MM-DD')`;
  return ref;
}

function fromClause(entry: ExportEntry, orgId: string): SQL {
  return entry.table
    ? sql`${raw(`${quote(entry.table)} t`)} where t.org_id = ${orgId}::uuid`
    : sql`${raw(`(${entry.select}) t`)} where true`;
}

/** The keyset page query: rows after `after` (the last row's key values), in key order. */
function pageQuery(
  entry: ExportEntry,
  orgId: string,
  types: Map<string, string>,
  after: string[] | null,
  limit: number,
): SQL {
  const select = [
    ...entry.columns.map(
      (column) => `${columnExpression(entry, column, types)} as ${quote(column)}`,
    ),
    ...entry.orderBy.map((column, index) => `t.${quote(column)}::text as "__k${index}"`),
  ].join(", ");
  const keyColumns = entry.orderBy.map((column) => `t.${quote(column)}`).join(", ");
  const keyset = after
    ? sql` and (${raw(keyColumns)}) > (${sql.join(
        after.map((value, index) => {
          const type =
            (entry.table && types.get(`${entry.table}.${entry.orderBy[index]!}`)) || "text";
          return sql`${value}::${raw(type)}`;
        }),
        sql`, `,
      )})`
    : sql``;
  return sql`select ${raw(select)} from ${fromClause(entry, orgId)}${keyset}
             order by ${raw(keyColumns)} limit ${limit}`;
}

/** How many rows the archive would hold: the precount of `TOO_MANY_ROWS`. */
export async function countOrgRows(
  tx: Transaction,
  orgId: string,
  registry: readonly ExportEntry[] = EXPORT_REGISTRY,
): Promise<number> {
  let total = 0;
  for (const entry of registry) {
    const { rows } = await tx.execute<{ n: string }>(
      sql`select count(*)::text as n from ${fromClause(entry, orgId)}`,
    );
    total += Number(rows[0]?.n ?? 0);
  }
  return total;
}

const encoder = new TextEncoder();

/**
 * Streams the archive for `orgId` into `writer` (the caller finishes or aborts the writer) and
 * returns the row counts, size and SHA-256. Throws `ExportTimeout` when the budget is spent.
 */
export async function writeOrgArchive(
  tx: Transaction,
  orgId: string,
  writer: Pick<ObjectWriter, "write">,
  options: ArchiveOptions,
): Promise<ArchiveResult> {
  const registry = options.registry ?? EXPORT_REGISTRY;
  const pageRows = options.pageRows ?? PAGE_ROWS;
  const started = options.clock.now().getTime();
  const checkBudget = () => {
    if (options.clock.now().getTime() - started > options.budgetMs) throw new ExportTimeout();
  };

  const hash = createHash("sha256");
  let sizeBytes = 0;
  const chunks: Uint8Array[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) zipError = error;
    else chunks.push(chunk);
  });
  // The zip emits synchronously while a file is pushed; storage is asynchronous, so after each
  // push the produced chunks are written before the next page is read.
  const drain = async () => {
    if (zipError) throw zipError;
    for (const chunk of chunks.splice(0)) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      await writer.write(chunk);
    }
  };

  const types = await columnTypes(tx, registry);
  const rowCounts: Record<string, number> = {};
  const mtime = options.meta.generatedAt;

  for (const entry of registry) {
    checkBudget();
    const file = new ZipDeflate(entry.file, { level: 6 });
    file.mtime = mtime;
    zip.add(file);
    file.push(encoder.encode(CSV_BOM + csvRow(entry.columns)), false);
    await drain();
    let count = 0;
    let after: string[] | null = null;
    for (;;) {
      checkBudget();
      const page: { rows: Record<string, unknown>[] } = await tx.execute<Record<string, unknown>>(
        pageQuery(entry, orgId, types, after, pageRows),
      );
      const rows = page.rows;
      if (rows.length > 0) {
        file.push(
          encoder.encode(rows.map((row) => csvRow(entry.columns.map((c) => row[c]))).join("")),
          false,
        );
        await drain();
      }
      count += rows.length;
      if (rows.length < pageRows) break;
      const last = rows[rows.length - 1]!;
      after = entry.orderBy.map((_, index) => String(last[`__k${index}`]));
    }
    file.push(new Uint8Array(0), true);
    await drain();
    rowCounts[entry.file] = count;
  }

  // Last, so it can state every file's row count.
  checkBudget();
  const manifest = {
    format_version: ARCHIVE_FORMAT_VERSION,
    organisation: { name: options.meta.orgName, slug: options.meta.orgSlug },
    generated_at: options.meta.generatedAt.toISOString(),
    requested_by: options.meta.requestedBy,
    files: registry.map((entry) => ({
      file: entry.file,
      columns: entry.columns,
      rows: rowCounts[entry.file] ?? 0,
    })),
  };
  const manifestFile = new ZipDeflate("manifest.json", { level: 6 });
  manifestFile.mtime = mtime;
  zip.add(manifestFile);
  manifestFile.push(encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`), true);
  zip.end();
  await drain();

  return { rowCounts, sizeBytes, sha256: hash.digest("hex") };
}
