import "server-only";
import { once } from "node:events";
import { Writable } from "node:stream";
import ExcelJS from "exceljs";
import { formatCell } from "@/lib/csv";
import type { ObjectWriter } from "../../../files/types";
import type { Cell, Column } from "../format";
import type { RowSink } from "./types";

/**
 * Excel (ADR-016): one sheet named after the report, a bold frozen header row, dates as dates,
 * money as numbers with two decimals, formula-leading text escaped like CSV. ExcelJS's streaming
 * writer pipes the zip into the object writer, so memory stays bounded however many rows.
 */
export async function xlsxSink(
  out: ObjectWriter,
  columns: readonly Column[],
  sheetName: string,
): Promise<RowSink> {
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      out.write(new Uint8Array(chunk)).then(() => callback(), callback);
    },
  });
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: sink, useStyles: true });
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31), {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const header = sheet.addRow(columns.map((column) => column.header));
  header.font = { bold: true };
  header.commit();
  return {
    write: async (rows) => {
      for (const cells of rows) {
        const row = sheet.addRow(cells.map((cell, i) => valueOf(columns[i]!, cell)));
        columns.forEach((column, i) => {
          if (column.type === "money") row.getCell(i + 1).numFmt = "0.00";
          if (column.type === "date") row.getCell(i + 1).numFmt = "yyyy-mm-dd";
        });
        row.commit();
      }
    },
    end: async () => {
      sheet.commit();
      const finished = once(sink, "finish");
      await workbook.commit();
      await finished;
    },
  };
}

function valueOf(column: Column, cell: Cell): ExcelJS.CellValue {
  if (cell === null) return null;
  if (column.type === "money") return Number(cell) / 100;
  if (column.type === "int") return Number(cell);
  if (column.type === "date") return new Date(`${cell}T00:00:00Z`);
  return formatCell(cell);
}
