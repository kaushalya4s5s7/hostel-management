import "server-only";
import ExcelJS from "exceljs";
import { z } from "zod";
import { CSV_BOM, csvRow } from "@/lib/csv";
import {
  exampleRow,
  fieldsOf,
  IMPORT_KIND_LABELS,
  IMPORT_KINDS,
  type ImportKind,
} from "@/lib/imports/fields";
import type { AuthzCtx } from "../identity/authorize";
import { authorizeImportRead, notFound, roleMayImport } from "./common";

/*
 * Templates (F5.1): a header row with the kind's field names, one example row (recognised and
 * skipped when the file comes back unchanged) and, for XLSX, a "Notes" sheet describing each
 * column. Built from the same field table that drives the mapping proposal and the row rules.
 */

export const templateSchema = z.strictObject({
  kind: z.enum(IMPORT_KINDS),
  format: z.enum(["csv", "xlsx"]).default("csv"),
});

export interface TemplateFile {
  bytes: Uint8Array;
  contentType: string;
  fileName: string;
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * `importTemplate` (`import.manage` and the kind rule): an accountant gets the opening-balances
 * template only. Every refusal, and a kind with no fields yet, is `NOT_FOUND`.
 */
export async function importTemplate(
  ctx: AuthzCtx,
  rawInput: { kind: string; format?: string },
): Promise<TemplateFile> {
  const parsed = templateSchema.safeParse(rawInput);
  if (!parsed.success) throw notFound();
  const { kind, format } = parsed.data;
  try {
    authorizeImportRead(ctx);
  } catch {
    throw notFound();
  }
  if (!roleMayImport(ctx.role, kind) || fieldsOf(kind).length === 0) throw notFound();
  return buildTemplate(kind, format);
}

export async function buildTemplate(
  kind: ImportKind,
  format: "csv" | "xlsx",
): Promise<TemplateFile> {
  const fields = fieldsOf(kind);
  const slug = IMPORT_KIND_LABELS[kind].toLowerCase().replace(/\s+/g, "-");
  if (format === "csv") {
    const text = CSV_BOM + csvRow(fields.map((f) => f.header)) + csvRow(exampleRow(kind));
    return {
      bytes: new TextEncoder().encode(text),
      contentType: "text/csv; charset=utf-8",
      fileName: `${slug}-template.csv`,
    };
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Import");
  sheet.addRow(fields.map((f) => f.header));
  sheet.addRow(exampleRow(kind));
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((column) => {
    column.width = 24;
    column.numFmt = "@";
  });
  const notes = workbook.addWorksheet("Notes");
  notes.addRow(["Column", "Required", "Format", "Example"]);
  for (const field of fields) {
    notes.addRow([field.header, field.required ? "Yes" : "No", field.format, field.example]);
  }
  notes.getRow(1).font = { bold: true };
  notes.columns.forEach((column) => (column.width = 40));
  const buffer = await workbook.xlsx.writeBuffer();
  return {
    bytes: new Uint8Array(buffer as ArrayBuffer),
    contentType: XLSX_TYPE,
    fileName: `${slug}-template.xlsx`,
  };
}
