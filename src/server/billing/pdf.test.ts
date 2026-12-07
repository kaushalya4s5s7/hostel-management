import { describe, expect, it } from "vitest";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { formatRupees, renderInvoicePdf } from "./pdf";

const snapshot: InvoiceSnapshot = {
  version: 1,
  number: "INV-000123",
  kind: "cycle",
  organization: { name: "Sunrise PG" },
  property: { name: "Sunrise House", address: "12 MG Road, Pune" },
  resident: { name: "Asha Rao", phoneMasked: "••••3210" },
  beds: [{ room: "101", bed: "A" }],
  period: { from: "2027-01-12", to: "2027-02-01" },
  issueDate: "2027-01-15",
  dueDate: "2027-01-15",
  lines: [
    {
      kind: "proration",
      description: "Rent, 12 Jan 2027 – 31 Jan 2027 (20 of 31 days)",
      amountPaise: 580_645,
      periodFrom: "2027-01-12",
      periodTo: "2027-02-01",
      capped: false,
    },
  ],
  totalPaise: 580_645,
  lateFee: { amountPaise: 20_000, graceDays: 5, appliesFrom: "2027-01-21" },
  adjusts: null,
};

describe("formatRupees (F7.3)", () => {
  // AC20: "Rs." because the standard PDF fonts have no rupee sign.
  it("writes Indian grouping with Rs. and the sign in front", () => {
    expect(formatRupees(580_645)).toBe("Rs. 5,806.45");
    expect(formatRupees(1_234_567_800)).toBe("Rs. 1,23,45,678.00");
    expect(formatRupees(0)).toBe("Rs. 0.00");
    expect(formatRupees(-464_516)).toBe("-Rs. 4,645.16");
  });
});

describe("renderInvoicePdf (F7.3)", () => {
  // AC20
  it("makes a PDF from the snapshot alone", async () => {
    const bytes = await renderInvoicePdf(snapshot);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1_000);
  });

  // AC20: the same snapshot gives the same document (creationDate is the issue date).
  it("renders the same bytes twice for the same snapshot", async () => {
    const [a, b] = [await renderInvoicePdf(snapshot), await renderInvoicePdf(snapshot)];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  // AC20: a void invoice's PDF is another document.
  it("renders a void invoice differently", async () => {
    const plain = await renderInvoicePdf(snapshot);
    const voided = await renderInvoicePdf(snapshot, { void: true });
    expect(Buffer.from(plain).equals(Buffer.from(voided))).toBe(false);
  });

  // AC20: an adjustment, a capped line, no late fee, many lines: all render.
  it("renders an adjustment with a negative line, and an invoice of many lines", async () => {
    const adjustment: InvoiceSnapshot = {
      ...snapshot,
      kind: "adjustment",
      lateFee: null,
      lines: [{ ...snapshot.lines[0]!, amountPaise: -464_516, capped: true }],
      totalPaise: -464_516,
      adjusts: { invoiceId: "x", number: "INV-000100", reason: "stay_credit", note: null },
    };
    expect(new TextDecoder().decode((await renderInvoicePdf(adjustment)).slice(0, 4))).toBe("%PDF");
    const many: InvoiceSnapshot = {
      ...snapshot,
      lines: Array.from({ length: 60 }, (_, i) => ({
        ...snapshot.lines[0]!,
        description: `Line ${i}`,
      })),
      totalPaise: 60 * 580_645,
    };
    expect(new TextDecoder().decode((await renderInvoicePdf(many)).slice(0, 4))).toBe("%PDF");
  });
});
