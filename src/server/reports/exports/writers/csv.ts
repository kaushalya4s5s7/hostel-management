import "server-only";
import { CSV_BOM, csvRow, formatCell } from "@/lib/csv";
import type { ObjectWriter } from "../../../files/types";
import { moneyText, type Cell, type Column } from "../format";
import type { RowSink } from "./types";

const encoder = new TextEncoder();

/** CSV (ADR-016): UTF-8 with BOM, RFC 4180, a header row, formula-leading text escaped. */
export async function csvSink(out: ObjectWriter, columns: readonly Column[]): Promise<RowSink> {
  await out.write(encoder.encode(CSV_BOM + csvRow(columns.map((column) => column.header))));
  const value = (column: Column, cell: Cell) =>
    cell !== null && column.type === "money" ? moneyText(Number(cell)) : cell;
  return {
    write: async (rows) => {
      if (rows.length === 0) return;
      const text = rows
        .map((row) => csvRow(row.map((cell, i) => formatCell(value(columns[i]!, cell)))))
        .join("");
      await out.write(encoder.encode(text));
    },
    end: async () => {},
  };
}
