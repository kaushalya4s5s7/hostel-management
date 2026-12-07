import "server-only";
import ExcelJS from "exceljs";
import { unzipSync } from "fflate";
import { SheetError, sheetFromRecords, type Sheet } from "./sheet";

/*
 * Reading an .xlsx (F5.1 "Parse"): the first sheet, every cell as text, a formula cell by its
 * cached value (never evaluated), a date cell as a calendar date. Before ExcelJS sees the file,
 * the zip's central directory is read and a file that declares more than the allowed
 * uncompressed size is refused (a zip bomb).
 */

/**
 * The total uncompressed size the zip declares, from its central directory only (nothing is
 * inflated). Throws when the bytes are not a readable zip.
 */
export function declaredUncompressedBytes(bytes: Uint8Array): number {
  let total = 0;
  unzipSync(bytes, {
    filter: (file) => {
      total += file.originalSize;
      return false;
    },
  });
  return total;
}

function textOf(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value && value.result !== undefined) {
      return textOf(value.result as ExcelJS.CellValue);
    }
    if ("formula" in value || "sharedFormula" in value) return "";
    if ("richText" in value) return value.richText.map((part) => part.text).join("");
    if ("text" in value) return String(value.text);
    if ("error" in value) return "";
  }
  return String(value);
}

export async function readXlsx(bytes: Uint8Array): Promise<Sheet> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new SheetError("NOT_A_WORKBOOK");
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new SheetError("NO_HEADER");
  const records: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      cells[column - 1] = textOf(cell.value);
    });
    for (let i = 0; i < cells.length; i += 1) cells[i] ??= "";
    records[rowNumber - 1] = cells;
  });
  for (let i = 0; i < records.length; i += 1) records[i] ??= [];
  return sheetFromRecords(records);
}
