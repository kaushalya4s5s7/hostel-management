import "server-only";
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { INVOICE_KIND_LABELS, ADJUSTMENT_REASON_LABELS } from "@/lib/billing/labels";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { formatDay } from "@/lib/stays";

/*
 * The invoice PDF (spec F7.3, ADR-016): drawn from the invoice's snapshot only, so it can never
 * disagree with what was issued. A4, the organisation and property on top, the resident, the
 * number, dates, lines with their periods, the total, the late-fee note, the invoice an
 * adjustment corrects, and a VOID mark across a void invoice. Amounts are written "Rs." because
 * the standard PDF fonts have no rupee sign; `creationDate` is fixed to the issue time so the
 * same snapshot renders the same document.
 */

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Integer paise → `Rs. 1,500.50` (the sign in front: `-Rs. 464.50`). */
export function formatRupees(paise: number): string {
  return `${paise < 0 ? "-" : ""}Rs. ${inr.format(Math.abs(paise) / 100)}`;
}

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: "Helvetica", color: "#1a1a1a" },
  header: { flexDirection: "row", justifyContent: "space-between", marginBottom: 24 },
  org: { fontSize: 16, fontFamily: "Helvetica-Bold" },
  muted: { color: "#555555" },
  title: { fontSize: 20, fontFamily: "Helvetica-Bold", textAlign: "right" },
  block: { marginBottom: 14 },
  label: { fontSize: 8, color: "#777777", textTransform: "uppercase", marginBottom: 2 },
  twoColumns: { flexDirection: "row", gap: 24, marginBottom: 14 },
  column: { flex: 1 },
  tableHead: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#999999",
    paddingBottom: 4,
    marginTop: 8,
    fontFamily: "Helvetica-Bold",
  },
  row: {
    flexDirection: "row",
    paddingVertical: 4,
    borderBottomWidth: 0.5,
    borderBottomColor: "#dddddd",
  },
  description: { flex: 5 },
  period: { flex: 3 },
  amount: { flex: 2, textAlign: "right" },
  totalRow: {
    flexDirection: "row",
    paddingVertical: 6,
    fontFamily: "Helvetica-Bold",
    fontSize: 12,
  },
  note: { marginTop: 14, padding: 8, backgroundColor: "#f3f3f3" },
  watermark: {
    position: "absolute",
    top: 330,
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 110,
    fontFamily: "Helvetica-Bold",
    color: "#d9d9d9",
    transform: "rotate(-30deg)",
  },
  footer: { position: "absolute", bottom: 24, left: 40, right: 40, fontSize: 8, color: "#888888" },
});

function periodText(from: string | null, to: string | null): string {
  if (!from || !to) return "";
  const last = new Date(`${to}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  return `${formatDay(from)} – ${formatDay(last.toISOString().slice(0, 10))}`;
}

function InvoiceDocument({ snapshot, voided }: { snapshot: InvoiceSnapshot; voided: boolean }) {
  const { lateFee, adjusts } = snapshot;
  return (
    <Document
      title={snapshot.number}
      author={snapshot.organization.name}
      subject={`${INVOICE_KIND_LABELS[snapshot.kind]} ${snapshot.number}`}
      creator="Hostel Management"
      producer="Hostel Management"
      creationDate={new Date(`${snapshot.issueDate}T00:00:00Z`)}
      modificationDate={new Date(`${snapshot.issueDate}T00:00:00Z`)}
    >
      <Page size="A4" style={styles.page}>
        {voided ? <Text style={styles.watermark}>VOID</Text> : null}
        <View style={styles.header}>
          <View>
            <Text style={styles.org}>{snapshot.organization.name}</Text>
            <Text>{snapshot.property.name}</Text>
            <Text style={styles.muted}>{snapshot.property.address}</Text>
          </View>
          <View>
            <Text style={styles.title}>{INVOICE_KIND_LABELS[snapshot.kind]}</Text>
            <Text style={{ textAlign: "right", fontSize: 12 }}>{snapshot.number}</Text>
            {voided ? (
              <Text style={{ textAlign: "right", fontFamily: "Helvetica-Bold" }}>VOID</Text>
            ) : null}
          </View>
        </View>

        <View style={styles.twoColumns}>
          <View style={styles.column}>
            <Text style={styles.label}>Billed to</Text>
            <Text>{snapshot.resident.name}</Text>
            <Text style={styles.muted}>Phone {snapshot.resident.phoneMasked}</Text>
            {snapshot.beds.map((bed) => (
              <Text key={`${bed.room}-${bed.bed}`} style={styles.muted}>
                Room {bed.room}, bed {bed.bed}
              </Text>
            ))}
          </View>
          <View style={styles.column}>
            <Text style={styles.label}>Dates</Text>
            <Text>Issued {formatDay(snapshot.issueDate)}</Text>
            <Text>Due {formatDay(snapshot.dueDate)}</Text>
            {snapshot.period ? (
              <Text style={styles.muted}>
                Period {periodText(snapshot.period.from, snapshot.period.to)}
              </Text>
            ) : null}
          </View>
        </View>

        {snapshot.provenance ? (
          <View style={styles.block}>
            <Text>
              Carried over from {snapshot.provenance.source}, as of{" "}
              {formatDay(snapshot.provenance.cutoverDate)}. {snapshot.provenance.batchNote}
              {snapshot.provenance.rowNote ? ` ${snapshot.provenance.rowNote}` : ""}
            </Text>
          </View>
        ) : null}

        {adjusts ? (
          <View style={styles.block}>
            <Text>
              Adjusts {adjusts.number} ({ADJUSTMENT_REASON_LABELS[adjusts.reason]})
              {adjusts.note ? `: ${adjusts.note}` : ""}
            </Text>
          </View>
        ) : null}

        <View style={styles.tableHead}>
          <Text style={styles.description}>Description</Text>
          <Text style={styles.period}>Period</Text>
          <Text style={styles.amount}>Amount</Text>
        </View>
        {snapshot.lines.map((line, index) => (
          <View key={index} style={styles.row} wrap={false}>
            <Text style={styles.description}>
              {line.description}
              {line.capped ? " (capped)" : ""}
            </Text>
            <Text style={styles.period}>{periodText(line.periodFrom, line.periodTo)}</Text>
            <Text style={styles.amount}>{formatRupees(line.amountPaise)}</Text>
          </View>
        ))}
        <View style={styles.totalRow}>
          <Text style={{ flex: 8, textAlign: "right" }}>Total</Text>
          <Text style={styles.amount}>{formatRupees(snapshot.totalPaise)}</Text>
        </View>

        {lateFee ? (
          <View style={styles.note}>
            <Text>
              A late fee of {formatRupees(lateFee.amountPaise)} is added if this invoice is not paid
              by {formatDay(snapshot.dueDate)} plus {lateFee.graceDays} day
              {lateFee.graceDays === 1 ? "" : "s"} of grace, from {formatDay(lateFee.appliesFrom)}.
            </Text>
          </View>
        ) : null}

        <Text style={styles.footer} fixed>
          {snapshot.number} · {snapshot.organization.name}
        </Text>
      </Page>
    </Document>
  );
}

/**
 * Renders an invoice's snapshot to PDF bytes. `voided` stamps VOID across the page: a void
 * invoice gets its own PDF, stored apart from the one first issued.
 */
export async function renderInvoicePdf(
  snapshot: InvoiceSnapshot,
  options: { void?: boolean } = {},
): Promise<Uint8Array> {
  const buffer = await renderToBuffer(
    <InvoiceDocument snapshot={snapshot} voided={options.void === true} />,
  );
  return new Uint8Array(buffer);
}
