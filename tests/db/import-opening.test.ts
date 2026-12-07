import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INVOICE_KIND_LABELS } from "@/lib/billing/labels";
import type { InvoiceSnapshot } from "@/lib/billing/snapshot";
import { voidInvoice } from "@/server/billing";
import { amountDue } from "@/server/billing/balance";
import { invoicePdfUrl, type PdfDeps } from "@/server/billing/invoice-pdf";
import { renderInvoicePdf } from "@/server/billing/pdf";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { commitImport, runDryRun, setImportMapping } from "@/server/imports";
import { createResident } from "@/server/residents/residents";
import { newBigOrg, newProperty } from "../support/allocation";
import {
  assertBillingInvariants,
  billDeps,
  clockOn,
  invoicesOf,
  ledgerOf,
  linesOf,
} from "../support/billing";
import {
  auditRows,
  batchRow,
  committedBatch,
  csv,
  importDeps,
  rowsOf,
  upload,
  validatedBatch,
  work,
  type Deps,
} from "../support/imports";
import {
  codeOf,
  database,
  newStaff,
  next,
  pool,
  setSubscription,
  type Org,
} from "../support/inventory";

/** Opening balances (bulk-import-04, AC10): control totals, provenance, billing's own writer. */
afterAll(() => pool.end());

const HEADER = ["Resident phone", "Amount due", "Due date", "Note"];
const SETTINGS = { cutoverDate: "2027-01-01", source: "Old register", note: "Migrated Jan 2027" };

let deps: Deps;
let org: Org;
let propertyId: string;
const phones: string[] = [];

async function resident(name: string): Promise<string> {
  const phone = String(9_900_000_000 + next());
  phones.push(phone);
  await createResident(
    org.ownerCtx,
    { fullName: `${name} ${phone}`, phone },
    { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
  );
  return phone;
}

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-open");
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  propertyId = (await newProperty(org, "OPEN", 2)).propertyId;
});

describe("opening balances (AC10)", () => {
  // AC10
  it("dry-runs 4 rows to 2 valid (total 350050), then refuses a wrong total and commits with the right one", async () => {
    const a = await resident("Open A");
    const b = await resident("Open B");
    const c = await resident("Open C");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [
        [a, "1,500.50", "2027-01-15", "December rent"],
        [b, "2000", "", ""],
        [c, "0", "", ""],
        ["9111111111", "5000", "", ""],
      ]),
      settings: SETTINGS,
    });
    const rows = await rowsOf(org.orgId, id);
    expect(rows.map((r) => [r.outcome, r.errors.map((e) => e.code)])).toEqual([
      ["valid", []],
      ["valid", []],
      ["invalid", ["OUT_OF_RANGE"]],
      ["invalid", ["RESIDENT_NOT_FOUND"]],
    ]);
    const validated = await batchRow(org.orgId, id);
    expect(validated.counts).toMatchObject({ valid: 2, invalid: 2 });
    expect([validated.control_count, validated.control_total_paise]).toEqual([2, "350050"]);
    expect([validated.cutover_date, validated.source]).toEqual(["2027-01-01", "Old register"]);

    // A wrong total creates nothing.
    const before = (await invoicesOf(org)).length;
    expect(
      await codeOf(
        commitImport(
          org.ownerCtx,
          { batchId: id, confirm: { count: 2, totalPaise: 350000 } },
          deps,
        ),
      ),
    ).toBe("TOTALS_MISMATCH");
    expect(await codeOf(commitImport(org.ownerCtx, { batchId: id }, deps))).toBe("TOTALS_MISMATCH");
    expect(
      await codeOf(
        commitImport(
          org.ownerCtx,
          { batchId: id, confirm: { count: 3, totalPaise: 350050 } },
          deps,
        ),
      ),
    ).toBe("TOTALS_MISMATCH");
    expect((await invoicesOf(org)).length).toBe(before);
    expect((await batchRow(org.orgId, id)).status).toBe("validated");

    const done = await committedBatch(org.ownerCtx, deps, id, { count: 2, totalPaise: 350050 });
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 2, failed: 2 });

    const issued = (await invoicesOf(org)).filter((i) => i.kind === "opening_balance");
    expect(issued).toHaveLength(2);
    // Gap-free numbers, one line each, the provenance in the snapshot, nothing due early or late.
    const numbers = (await invoicesOf(org)).map((i) => Number(i.number.slice(4)));
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
    const first = issued.find((i) => i.total_paise === "150050")!;
    const second = issued.find((i) => i.total_paise === "200000")!;
    expect(first.due_date).toBe("2027-01-15");
    expect(second.due_date).toBe("2027-01-01");
    for (const invoice of issued) {
      const lines = await linesOf(org, invoice.id);
      expect(lines.map((l) => [l.kind, l.amount_paise])).toEqual([
        ["opening_balance", invoice.total_paise],
      ]);
      const snapshot = invoice.snapshot as unknown as InvoiceSnapshot;
      expect(snapshot.kind).toBe("opening_balance");
      expect(snapshot.provenance).toMatchObject({
        source: "Old register",
        batchNote: "Migrated Jan 2027",
        cutoverDate: "2027-01-01",
        batchId: id,
      });
      expect(invoice.late_fee_paise).toBe("0");
      expect(invoice.late_fee_from).toBeNull();
      // One ledger transaction of type opening_balance: receivable +, revenue_rent -.
      const ledger = await ledgerOf(org, invoice.id);
      expect(ledger.map((l) => [l.type, l.account, l.amount_paise])).toEqual(
        expect.arrayContaining([
          ["opening_balance", "receivable", invoice.total_paise],
          ["opening_balance", "revenue_rent", `-${invoice.total_paise}`],
        ]),
      );
      expect(ledger.reduce((sum, l) => sum + Number(l.amount_paise), 0)).toBe(0);
    }
    expect(first.snapshot).toMatchObject({ provenance: { rowNote: "December rent" } });
    const memo = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ memo: string }>(
            sql`select memo from ledger_transactions where source_id = ${first.id}`,
          )
        ).rows[0]!.memo,
      database,
    );
    expect(memo).toContain("Old register");
    expect(memo).toContain("Migrated Jan 2027");
    // No late-fee job; amountDue is the amount.
    const lateJobs = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from jobs where type = 'billing.late_fee'`,
          )
        ).rows[0]!.n,
      database,
    );
    expect(lateJobs).toBe(0);
    const due = await withTenant(
      org,
      (tx) =>
        amountDue(
          tx,
          issued.map((i) => i.id),
        ),
      database,
    );
    expect([...due.values()].sort()).toEqual([150050, 200000]);
    await assertBillingInvariants(org);
    // Each invoice is audited `invoice.issued` with its kind and the batch.
    const audited = (await auditRows(org.orgId, "invoice.issued")).filter(
      (r) => r.after?.importBatchId === id,
    );
    expect(audited).toHaveLength(2);
    expect(audited.every((r) => r.after?.kind === "opening_balance")).toBe(true);
  });

  // AC10
  it("refuses a mapping without the source, the note or the cutover date", async () => {
    const phone = await resident("Open Map");
    const up = await upload(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [[phone, "100", "", ""]]),
    });
    await work(org.orgId, up.jobId, deps);
    const mapping = (await batchRow(org.orgId, up.batchId)).mapping!;
    for (const missing of ["cutoverDate", "source", "note"] as const) {
      const settings: Record<string, string> = { ...SETTINGS };
      delete settings[missing];
      expect(
        await codeOf(
          setImportMapping(org.ownerCtx, { batchId: up.batchId, mapping, ...settings }, deps),
        ),
      ).toBe("VALIDATION_FAILED");
    }
    expect(
      await codeOf(
        setImportMapping(
          org.ownerCtx,
          { batchId: up.batchId, mapping, ...SETTINGS, source: "x".repeat(121) },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      await codeOf(
        setImportMapping(org.ownerCtx, { batchId: up.batchId, mapping, ...SETTINGS }, deps),
      ),
    ).toBe("ok");
    expect(await codeOf(runDryRun(org.ownerCtx, { batchId: up.batchId }, deps))).toBe("ok");
  });

  // AC10
  it("marks a resident who has an opening balance as exists, refuses a second live one at the database, and imports again after a void", async () => {
    const phone = await resident("Open Twice");
    const first = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [[phone, "700", "", "first"]]),
      settings: SETTINGS,
    });
    await committedBatch(org.ownerCtx, deps, first, { count: 1, totalPaise: 70000 });
    const invoice = (await invoicesOf(org)).find(
      (i) => i.kind === "opening_balance" && i.total_paise === "70000",
    )!;

    const second = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [[phone, "800", "", "second"]]),
      settings: SETTINGS,
    });
    expect((await rowsOf(org.orgId, second)).map((r) => r.outcome)).toEqual(["exists"]);

    // Bypassing the services: the unique index refuses a second live opening balance.
    const insert = withTenant(
      org,
      (tx) =>
        tx.execute(sql`insert into invoices (org_id, property_id, resident_id, number, kind,
                                             issue_date, due_date, total_paise, snapshot)
                       values (${org.orgId}, ${propertyId}, ${invoice.resident_id}, 'INV-BYPASS',
                               'opening_balance', '2027-01-01', '2027-01-01', 0, '{}'::jsonb)`),
      database,
    );
    await expect(insert).rejects.toMatchObject({
      cause: { code: "23505", constraint: "invoices_opening_balance_key" },
    });

    // A void frees the key: the same resident can be imported again.
    const voided = await voidInvoice(
      org.ownerCtx,
      { invoiceId: invoice.id, reason: "Wrong figure" },
      billDeps(clockOn("2027-01-02")),
    );
    expect(voided.status).toBe("applied");
    const third = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [[phone, "900", "", "third"]]),
      settings: SETTINGS,
    });
    expect((await rowsOf(org.orgId, third)).map((r) => r.outcome)).toEqual(["valid"]);
    const done = await committedBatch(org.ownerCtx, deps, third, { count: 1, totalPaise: 90000 });
    expect(done.counts).toMatchObject({ created: 1 });
    await assertBillingInvariants(org);
  });

  // AC10
  it("flags the same resident twice in one file, and a phone shared by two residents", async () => {
    const phone = await resident("Open Dup");
    const shared = String(9_900_000_000 + next());
    for (const name of ["Share One", "Share Two"]) {
      await createResident(
        org.ownerCtx,
        { fullName: `${name} ${shared}`, phone: shared, confirmDuplicate: true },
        { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
      );
    }
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [
        [phone, "100", "", ""],
        [phone, "200", "", ""],
        [shared, "300", "", ""],
      ]),
      settings: SETTINGS,
    });
    expect(
      (await rowsOf(org.orgId, id)).map((r) => [r.outcome, r.errors.map((e) => e.code)]),
    ).toEqual([
      ["valid", []],
      ["invalid", ["DUPLICATE_IN_FILE"]],
      ["invalid", ["AMBIGUOUS_RESIDENT"]],
    ]);
  });

  // AC10
  it("finds a resident by email when the phone is empty, and only within the person's scope", async () => {
    const email = `open-${next()}@example.com`;
    const phone = String(9_900_000_000 + next());
    await createResident(
      org.ownerCtx,
      { fullName: "Open Email", phone, email },
      { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
    );
    const hostel = (await newProperty(org, "OPENB", 1)).propertyId;
    const outsider = String(9_900_000_000 + next());
    await createResident(
      org.ownerCtx,
      { fullName: "Open Elsewhere", phone: outsider, preferredPropertyId: hostel },
      { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
    );
    const accountant = await newStaff(org, "accountant", [propertyId]);
    const id = await validatedBatch(accountant.ctx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(
        ["Resident phone", "Resident email", "Amount due"],
        [
          ["", email, "100"],
          [outsider, "", "100"],
        ],
      ),
      settings: SETTINGS,
    });
    expect(
      (await rowsOf(org.orgId, id)).map((r) => [r.outcome, r.errors.map((e) => e.code)]),
    ).toEqual([
      ["valid", []],
      ["invalid", ["RESIDENT_NOT_FOUND"]],
    ]);
  });
});

describe("the invoice PDF (AC10)", () => {
  // AC10
  it("renders titled Opening balance with the provenance in its snapshot", async () => {
    const phone = await resident("Open Pdf");
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "opening_balances",
      propertyId,
      bytes: csv(HEADER, [[phone, "321", "", "pdf row"]]),
      settings: SETTINGS,
    });
    await committedBatch(org.ownerCtx, deps, id, { count: 1, totalPaise: 32100 });
    const invoice = (await invoicesOf(org)).find(
      (i) => i.kind === "opening_balance" && i.total_paise === "32100",
    )!;
    const local = createLocalStorage({
      dir: await mkdtemp(join(tmpdir(), "hostel-open-pdf-")),
      secret: "test-only-secret-0123456789abcdef-opening",
    });
    const seen: InvoiceSnapshot[] = [];
    const pdfDeps: PdfDeps = {
      ...billDeps(clockOn("2027-01-20")),
      storage: local,
      render: async (snapshot, options) => {
        seen.push(snapshot);
        return renderInvoicePdf(snapshot, options);
      },
    };
    const { url, fileName } = await invoicePdfUrl(org.ownerCtx, { invoiceId: invoice.id }, pdfDeps);
    expect(fileName).toBe(`${invoice.number}.pdf`);
    const token = new URL(url, "http://x").searchParams.get("token")!;
    const served = await local.serveDownload(token);
    expect(new TextDecoder().decode(served!.bytes.slice(0, 4))).toBe("%PDF");
    expect(INVOICE_KIND_LABELS[seen[0]!.kind]).toBe("Opening balance");
    expect(seen[0]!.provenance).toMatchObject({ source: "Old register", rowNote: "pdf row" });
  });
});
