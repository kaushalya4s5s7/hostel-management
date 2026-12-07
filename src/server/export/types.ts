/*
 * The export registry's types (spec subscriptions-part-2, ADR-024). Every tenant table is
 * classified once, in its own module, for two uses: the organisation export (which columns go
 * into the archive) and the purge after closure (what happens to personal data). A test
 * (`tests/db/export-registry.test.ts`) fails when a tenant table or column is missing.
 */

/** What purge does to a table's rows. */
export type PurgeRule =
  /**
   * Personal columns get a replacement: `null` where the column allows it, else a fixed
   * placeholder that passes the column's checks. Every `personal` column needs one.
   */
  | { kind: "anonymise"; set: Readonly<Record<string, string | null>> }
  /** Append-only or statutory records stay as they are, with the reason why. */
  | { kind: "retain"; reason: string };

interface EntryBase {
  /** The CSV's name in the archive, e.g. `residents.csv`. */
  file: string;
  /** Columns exported, in order (SQL names). */
  columns: readonly string[];
  /** Columns not exported, each with the reason (secrets, hashes, storage and idempotency keys). */
  omit: Readonly<Record<string, string>>;
  /** A unique, keyset-pageable order: columns of type uuid, bigint, integer or text. */
  orderBy: readonly string[];
  /** Columns that hold personal data (names, phones, emails, free text, file names). */
  personal: readonly string[];
  purge: PurgeRule;
}

/** A tenant table: read where `org_id` is the organisation. */
export interface TableEntry extends EntryBase {
  table: string;
  select?: undefined;
}

/**
 * A derived file (e.g. `people.csv`): a SELECT whose output columns are `columns`, run in the
 * same tenant transaction. Not covered by the table coverage test; never purged.
 */
export interface SelectEntry extends EntryBase {
  table?: undefined;
  /** A SELECT with no trailing semicolon; tenant tables inside are filtered by RLS. */
  select: string;
  purge: { kind: "retain"; reason: string };
}

export type ExportEntry = TableEntry | SelectEntry;

/** Tenant tables that are not exported, each with the reason. */
export type ExportExcluded = Readonly<Record<string, string>>;

export function isTableEntry(entry: ExportEntry): entry is TableEntry {
  return entry.table !== undefined;
}
