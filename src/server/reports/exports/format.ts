/** How a report cell is typed; each writer formats it its own way (money is paise, never a float). */
export type ColumnType = "text" | "date" | "money" | "int";
export interface Column {
  header: string;
  type: ColumnType;
}
/** text, `YYYY-MM-DD`, paise or a whole number; null is empty. */
export type Cell = string | number | null;

/** Integer paise → `1234.56` by integer arithmetic (the sign in front: `-5.00`). */
export function moneyText(paise: number): string {
  const abs = Math.abs(paise);
  return `${paise < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** A cell as plain text for CSV (formula escaping is the CSV writer's) and PDF. */
export function plainCell(column: Column, cell: Cell): string {
  if (cell === null) return "";
  if (column.type === "money") return moneyText(Number(cell));
  return String(cell);
}
