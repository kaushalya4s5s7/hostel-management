import "server-only";
import { readCsv, type Sheet } from "./sheet";
import { readXlsx } from "./xlsx";

/** Reads a stored file as a sheet by its format. */
export async function readSheet(format: "csv" | "xlsx", bytes: Uint8Array): Promise<Sheet> {
  return format === "csv" ? readCsv(bytes) : readXlsx(bytes);
}
