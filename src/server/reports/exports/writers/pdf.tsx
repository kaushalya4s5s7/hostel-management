import "server-only";
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatDay } from "@/lib/stays";
import type { ObjectWriter } from "../../../files/types";
import type { Cell, Column } from "../format";
import type { PdfMeta, RowSink } from "./types";

const styles = StyleSheet.create({
  page: { padding: 28, fontSize: 8, fontFamily: "Helvetica", color: "#1a1a1a" },
  org: { fontSize: 9, color: "#555555" },
  title: { fontSize: 16, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  line: { color: "#555555", marginBottom: 1 },
  head: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#999999",
    paddingBottom: 3,
    marginTop: 10,
    fontFamily: "Helvetica-Bold",
  },
  row: {
    flexDirection: "row",
    paddingVertical: 3,
    borderBottomWidth: 0.5,
    borderBottomColor: "#dddddd",
  },
  cell: { flex: 1, paddingRight: 4 },
  right: { textAlign: "right" },
  count: { marginTop: 8, fontFamily: "Helvetica-Bold" },
});

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Standard PDF fonts have no rupee sign, so money reads "Rs. 1,234.56" (as the invoice PDF). */
function shown(column: Column, cell: Cell): string {
  if (cell === null) return "";
  if (column.type === "money") {
    const paise = Number(cell);
    return paise < 0 ? `-Rs. ${inr.format(-paise / 100)}` : `Rs. ${inr.format(paise / 100)}`;
  }
  if (column.type === "date") return formatDay(String(cell));
  return String(cell);
}

function ReportDocument({
  meta,
  columns,
  rows,
}: {
  meta: PdfMeta;
  columns: readonly Column[];
  rows: readonly (readonly Cell[])[];
}) {
  return (
    <Document title={meta.title} creationDate={new Date(meta.asOfIso)}>
      <Page size="A4" orientation="landscape" style={styles.page}>
        <Text style={styles.org}>{meta.orgName}</Text>
        <Text style={styles.title}>{meta.title}</Text>
        {meta.filters.map((filter) => (
          <Text key={filter} style={styles.line}>
            {filter}
          </Text>
        ))}
        <Text style={styles.line}>As of {meta.asOf}</Text>
        <View style={styles.head} fixed>
          {columns.map((column) => (
            <Text
              key={column.header}
              style={[styles.cell, ...(column.type === "money" ? [styles.right] : [])]}
            >
              {column.header}
            </Text>
          ))}
        </View>
        {rows.map((row, r) => (
          <View key={r} style={styles.row} wrap={false}>
            {columns.map((column, i) => (
              <Text
                key={column.header}
                style={[styles.cell, ...(column.type === "money" ? [styles.right] : [])]}
              >
                {shown(column, row[i] ?? null)}
              </Text>
            ))}
          </View>
        ))}
        <Text style={styles.count}>
          {rows.length} {rows.length === 1 ? "row" : "rows"}
        </Text>
      </Page>
    </Document>
  );
}

/** PDF (ADR-016): A4 landscape, held in memory, so the caller caps the rows (`EXPORT_PDF_MAX_ROWS`). */
export function pdfSink(out: ObjectWriter, columns: readonly Column[], meta: PdfMeta): RowSink {
  const rows: (readonly Cell[])[] = [];
  return {
    write: async (batch) => {
      rows.push(...batch);
    },
    end: async () => {
      const buffer = await renderToBuffer(
        <ReportDocument meta={meta} columns={columns} rows={rows} />,
      );
      await out.write(new Uint8Array(buffer));
    },
  };
}
