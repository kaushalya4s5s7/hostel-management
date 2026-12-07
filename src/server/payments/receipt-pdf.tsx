import "server-only";
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { PAYMENT_METHOD_LABELS } from "@/lib/payments/labels";
import type { ReceiptSnapshot } from "@/lib/payments/snapshot";
import { formatDay } from "@/lib/stays";

/*
 * The receipt PDF (spec F8.2, ADR-016): drawn from the payment's snapshot only, so it can never
 * disagree with what was received. A4, the organisation and property on top, who paid, the
 * number, date, method, reference, what each part paid, any advance credit, and a REVERSED mark
 * across a reversed payment. Amounts are written "Rs." because the standard PDF fonts have no
 * rupee sign; `creationDate` is fixed to the received date so the same snapshot renders the same
 * document.
 */

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Integer paise → `Rs. 1,500.50`. */
export function formatRupees(paise: number): string {
  return `${paise < 0 ? "-" : ""}Rs. ${inr.format(Math.abs(paise) / 100)}`;
}

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: "Helvetica", color: "#1a1a1a" },
  header: { flexDirection: "row", justifyContent: "space-between", marginBottom: 24 },
  org: { fontSize: 16, fontFamily: "Helvetica-Bold" },
  muted: { color: "#555555" },
  title: { fontSize: 20, fontFamily: "Helvetica-Bold", textAlign: "right" },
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
  description: { flex: 6 },
  amount: { flex: 2, textAlign: "right" },
  totalRow: {
    flexDirection: "row",
    paddingVertical: 6,
    fontFamily: "Helvetica-Bold",
    fontSize: 12,
  },
  watermark: {
    position: "absolute",
    top: 330,
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 90,
    fontFamily: "Helvetica-Bold",
    color: "#d9d9d9",
    transform: "rotate(-30deg)",
  },
  footer: { position: "absolute", bottom: 24, left: 40, right: 40, fontSize: 8, color: "#888888" },
});

function ReceiptDocument({ snapshot, reversed }: { snapshot: ReceiptSnapshot; reversed: boolean }) {
  return (
    <Document
      title={snapshot.number}
      author={snapshot.organization.name}
      subject={`Receipt ${snapshot.number}`}
      creator="Hostel Management"
      producer="Hostel Management"
      creationDate={new Date(`${snapshot.receivedOn}T00:00:00Z`)}
      modificationDate={new Date(`${snapshot.receivedOn}T00:00:00Z`)}
    >
      <Page size="A4" style={styles.page}>
        {reversed ? <Text style={styles.watermark}>REVERSED</Text> : null}
        <View style={styles.header}>
          <View>
            <Text style={styles.org}>{snapshot.organization.name}</Text>
            <Text>{snapshot.property.name}</Text>
            <Text style={styles.muted}>{snapshot.property.address}</Text>
          </View>
          <View>
            <Text style={styles.title}>Receipt</Text>
            <Text style={{ textAlign: "right", fontSize: 12 }}>{snapshot.number}</Text>
            {reversed ? (
              <Text style={{ textAlign: "right", fontFamily: "Helvetica-Bold" }}>REVERSED</Text>
            ) : null}
          </View>
        </View>

        <View style={styles.twoColumns}>
          <View style={styles.column}>
            <Text style={styles.label}>Received from</Text>
            <Text>{snapshot.resident.name}</Text>
            <Text style={styles.muted}>Phone {snapshot.resident.phoneMasked}</Text>
          </View>
          <View style={styles.column}>
            <Text style={styles.label}>Payment</Text>
            <Text>Received {formatDay(snapshot.receivedOn)}</Text>
            <Text>{PAYMENT_METHOD_LABELS[snapshot.method]}</Text>
            {snapshot.reference ? (
              <Text style={styles.muted}>Reference {snapshot.reference}</Text>
            ) : null}
            <Text style={styles.muted}>
              {snapshot.method === "online" && snapshot.providerPaymentId
                ? `Online, payment ${snapshot.providerPaymentId}`
                : `Recorded by ${snapshot.recordedBy}`}
            </Text>
          </View>
        </View>

        <View style={styles.tableHead}>
          <Text style={styles.description}>Applied to</Text>
          <Text style={styles.amount}>Amount</Text>
        </View>
        {snapshot.allocations.map((allocation) => (
          <View key={allocation.invoiceId} style={styles.row} wrap={false}>
            <Text style={styles.description}>Invoice {allocation.invoiceNumber}</Text>
            <Text style={styles.amount}>{formatRupees(allocation.amountPaise)}</Text>
          </View>
        ))}
        {snapshot.creditPaise > 0 ? (
          <View style={styles.row} wrap={false}>
            <Text style={styles.description}>Advance credit (used on later invoices)</Text>
            <Text style={styles.amount}>{formatRupees(snapshot.creditPaise)}</Text>
          </View>
        ) : null}
        <View style={styles.totalRow}>
          <Text style={{ flex: 6, textAlign: "right" }}>Total received</Text>
          <Text style={styles.amount}>{formatRupees(snapshot.amountPaise)}</Text>
        </View>

        <Text style={styles.footer} fixed>
          {snapshot.number} · {snapshot.organization.name}
        </Text>
      </Page>
    </Document>
  );
}

/**
 * Renders a payment's snapshot to PDF bytes. `reversed` stamps REVERSED across the page: a
 * reversed payment gets its own PDF, stored apart from the one first issued.
 */
export async function renderReceiptPdf(
  snapshot: ReceiptSnapshot,
  options: { reversed?: boolean } = {},
): Promise<Uint8Array> {
  const buffer = await renderToBuffer(
    <ReceiptDocument snapshot={snapshot} reversed={options.reversed === true} />,
  );
  return new Uint8Array(buffer);
}
