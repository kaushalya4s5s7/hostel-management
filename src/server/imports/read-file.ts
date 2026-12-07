import "server-only";
import { readCsv, type Sheet } from "./sheet";

/** Reads a stored file as a sheet by its format (the XLSX reader arrives with ticket 02). */
export async function readSheet(format: "csv" | "xlsx", bytes: Uint8Array): Promise<Sheet> {
  if (format === "csv") return readCsv(bytes);
  throw new Error("xlsx is not supported yet");
}
