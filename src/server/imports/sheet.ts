import "server-only";
import Papa from "papaparse";

/*
 * Reading a file into rows (F5.1 "Parse"). The first sheet only; every cell is text; a data
 * row keeps the number it has in the spreadsheet (the header is row 1); blank rows are dropped
 * after numbering. Limits: 100 headers, 1,000 characters per cell.
 */

export const MAX_HEADERS = 100;
export const MAX_CELL_CHARS = 1000;

export interface SheetRow {
  rowNumber: number;
  cells: string[];
}
export interface Sheet {
  headers: string[];
  rows: SheetRow[];
}

/** A file that cannot be read as a sheet; `code` is stored as the batch's last error. */
export class SheetError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Duplicate and blank headers made unique so a row can be an object keyed by header. */
export function uniqueHeaders(raw: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((value, index) => {
    const base = value.trim() === "" ? `Column ${index + 1}` : value.trim();
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

function clip(value: string): string {
  const text = value.replace(/\r\n?/g, "\n").trim();
  return text.length > MAX_CELL_CHARS ? text.slice(0, MAX_CELL_CHARS) : text;
}

/** Turns records (the header first) into a sheet. Shared by the CSV and XLSX readers. */
export function sheetFromRecords(records: readonly (readonly string[])[]): Sheet {
  const first = records[0];
  if (!first || first.every((cell) => cell.trim() === "")) throw new SheetError("NO_HEADER");
  // Trailing empty header cells are not columns.
  let width = first.length;
  while (width > 0 && first[width - 1]!.trim() === "") width -= 1;
  if (width > MAX_HEADERS) throw new SheetError("TOO_MANY_COLUMNS");
  const headers = uniqueHeaders(first.slice(0, width));
  const rows: SheetRow[] = [];
  records.forEach((record, index) => {
    if (index === 0) return;
    const cells = headers.map((_, column) => clip(record[column] ?? ""));
    if (cells.every((cell) => cell === "")) return;
    rows.push({ rowNumber: index + 1, cells });
  });
  return { headers, rows };
}

/** A CSV (RFC 4180, a UTF-8 BOM allowed). */
export function readCsv(bytes: Uint8Array): Sheet {
  let text = new TextDecoder("utf-8").decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: false,
    delimiter: ",",
  });
  const records = parsed.data.map((record) => record.map((cell) => String(cell ?? "")));
  // A trailing newline leaves one empty record at the end: it is a blank row, dropped below.
  return sheetFromRecords(records);
}
