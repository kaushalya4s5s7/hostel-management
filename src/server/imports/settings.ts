import "server-only";
import { AppError } from "../errors";
import type { ImportKind } from "@/lib/imports/fields";

type Settings = { cutoverDate?: string; source?: string; note?: string };

function invalid(field: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", message, { [field]: [message] });
}

/**
 * The batch-level values a kind needs besides the column mapping. Opening balances need the
 * cutover date, where the figures come from (at most 120 characters) and a note (at most 500):
 * the provenance of every balance (F5.4). Returns the columns to store; throws
 * `VALIDATION_FAILED` for a missing or malformed one. Other kinds store nothing.
 */
export function checkBatchSettings(
  kind: ImportKind,
  input: Settings,
): { cutoverDate?: string | null; source?: string | null; note?: string | null } {
  if (kind !== "opening_balances" && kind !== "occupancy") return {};
  const date = (input.cutoverDate ?? "").trim();
  const real =
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    new Date(`${date}T00:00:00Z`).toISOString().startsWith(date);
  if (!real) throw invalid("cutoverDate", "Enter the date the old figures are as of.");
  const source = (input.source ?? "").trim();
  if (source === "") throw invalid("source", "Say where the figures come from.");
  if (source.length > 120) throw invalid("source", "Use at most 120 characters.");
  const note = (input.note ?? "").trim();
  if (note === "") throw invalid("note", "Add a note about these figures.");
  if (note.length > 500) throw invalid("note", "Use at most 500 characters.");
  return { cutoverDate: date, source, note };
}

/**
 * The confirmation `commitImport` needs for kinds that move money (opening balances): the count
 * and total must equal the dry run's, else `TOTALS_MISMATCH`. Other kinds need none.
 */
export function checkCommitConfirmation(
  batch: { kind: ImportKind; controlCount: number | null; controlTotalPaise: number | null },
  confirm: { count: number; totalPaise: number } | undefined,
): void {
  if (batch.kind !== "opening_balances" && batch.kind !== "occupancy") return;
  if (
    !confirm ||
    confirm.count !== batch.controlCount ||
    confirm.totalPaise !== batch.controlTotalPaise
  ) {
    throw new AppError(
      "TOTALS_MISMATCH",
      "The count and total you entered don't match the dry run. Check the old figures and try again.",
    );
  }
}
