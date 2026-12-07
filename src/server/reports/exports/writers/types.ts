import type { Cell } from "../format";

/** What a format writer offers the job: rows in order, then `end`. */
export interface RowSink {
  write(rows: readonly (readonly Cell[])[]): Promise<void>;
  end(): Promise<void>;
}

/** What the PDF prints around the table. */
export interface PdfMeta {
  title: string;
  orgName: string;
  filters: readonly string[];
  /** The instant in words ("10 Jan 2027, 9:30:00 am IST"). */
  asOf: string;
  /** The same instant as ISO text, for the document's creation date. */
  asOfIso: string;
}
