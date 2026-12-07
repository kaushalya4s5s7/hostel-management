import "server-only";
import type { Transaction } from "../db/tenant";
import type { BatchRecord, ImportDeps, RowError } from "./common";

/*
 * What a kind of import supplies: the rules of its dry run and the write of one row at commit.
 * The pipeline (parse, mapping, dry run, review, commit, report) is the same for every kind.
 */

export type Outcome = "valid" | "invalid" | "duplicate" | "exists";

export interface StagedRow {
  id: string;
  rowNumber: number;
  /** The cells by header. */
  data: Record<string, string>;
  norm: unknown;
  resolution: "skip" | "create" | null;
  outcome: string;
}

export interface Verdict {
  id: string;
  outcome: Outcome;
  errors: RowError[];
  /** The normalised values the commit writes from; null for an invalid row. */
  norm: Record<string, unknown> | null;
}

export interface ValidateContext {
  tx: Transaction;
  batch: BatchRecord;
  /** Field key → the file header mapped to it. */
  headerOf: Record<string, string>;
  limits: ImportDeps["limits"];
  now: Date;
  /** The properties the person who started the dry run may see: `all`, or their ids. */
  scope: "all" | readonly string[];
}

export interface CommitContext {
  tx: Transaction;
  batch: BatchRecord;
  actor: { userId: string; role: string };
  now: Date;
  limits: ImportDeps["limits"];
}

export interface KindHandler {
  /** Judges one chunk of rows, in row order; looks things up once per chunk. */
  validateChunk(vc: ValidateContext, rows: StagedRow[]): Promise<Verdict[]>;
  /**
   * Batch-wide checks once every row has its verdict (the plan's bed quota). May change rows;
   * returns extra counts to store (a `blockingError` refuses the commit).
   */
  finishValidation?(
    tx: Transaction,
    batch: BatchRecord,
  ): Promise<{ blockingError?: string; control?: { count: number; totalPaise: number } }>;
  /** Writes one valid row through the domain function; returns the created record's id. */
  commitRow(cc: CommitContext, row: StagedRow): Promise<string>;
}

/** The value a row holds for a field (empty when the field is not mapped). */
export function cellOf(
  vc: Pick<ValidateContext, "headerOf">,
  row: StagedRow,
  field: string,
): string {
  const header = vc.headerOf[field];
  return header === undefined ? "" : (row.data[header] ?? "").trim();
}
