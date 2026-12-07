import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getInvoice, invoicePdfUrl, listInvoices } from "@/server/billing";
import { getImport, importReport, listImportRows, listImports } from "@/server/imports";
import { importDeps } from "../support/imports";
import { withTenant } from "@/server/db/tenant";
import { listPayments } from "@/server/payments";
import { receiptPdfUrl } from "@/server/payments/receipt-url";
import { createLocalStorage } from "@/server/files/local";
import {
  createProperty,
  getProperty,
  listProperties,
  updateProperty,
} from "@/server/inventory/properties";
import {
  codeOf,
  ctxOf,
  database,
  deps,
  pool,
  setSubscription,
  type Org,
} from "../support/inventory";
import { billDeps, clockOn } from "../support/billing";
import {
  seedWriteFixtures,
  writeActions,
  writeBase as base,
  type WriteFixtures,
} from "../support/write-actions";

/**
 * Read-only mode against the real database (subscriptions-and-support-03, AC5): once the grace
 * period is over, every write action of the merged code base is refused with ORG_READ_ONLY and
 * changes no row, while reads still work; during grace nothing is refused.
 */
afterAll(() => pool.end());

const DAY = 86_400_000;

async function counts(org: Org) {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (
        await tx.execute<Record<string, number>>(sql`select
          (select count(*)::int from properties) as properties,
          (select count(*)::int from rooms) as rooms,
          (select count(*)::int from beds) as beds,
          (select count(*)::int from blocks) as blocks,
          (select count(*)::int from floors) as floors,
          (select count(*)::int from room_types) as room_types,
          (select count(*)::int from rate_cards) as rate_cards,
          (select count(*)::int from invitations) as invitations,
          (select count(*)::int from residents) as residents,
          (select count(*)::int from documents) as documents,
          (select count(*)::int from stays) as stays,
          (select count(*)::int from invoices) as invoices,
          (select count(*)::int from invoice_lines) as invoice_lines,
          (select count(*)::int from invoice_corrections) as invoice_corrections,
          (select count(*)::int from ledger_transactions) as ledger_transactions,
          (select count(*)::int from cycle_runs) as cycle_runs,
          (select count(*)::int from charge_templates) as charge_templates,
          (select count(*)::int from stay_charges) as stay_charges,
          (select count(*)::int from billing_settings) as billing_settings,
          (select count(*)::int from jobs) as jobs,
          (select count(*)::int from payments) as payments,
          (select count(*)::int from payment_allocations) as payment_allocations,
          (select count(*)::int from payment_events) as payment_events,
          (select count(*)::int from receipt_sequences) as receipt_sequences,
          (select count(*)::int from provider_settlements) as provider_settlements,
          (select count(*)::int from expenses) as expenses,
          (select count(*)::int from report_exports) as report_exports,
          (select count(*)::int from import_batches) as import_batches,
          (select count(*)::int from import_rows) as import_rows,
          (select count(*)::int from audit_log) as audit`)
      ).rows[0]!,
    database,
  );
}

describe("a read-only organisation (AC5)", () => {
  let fixtures: WriteFixtures;
  let org: Org;
  let propertyId: string;

  beforeAll(async () => {
    fixtures = await seedWriteFixtures("lapse");
    ({ org, propertyId } = fixtures);
  });

  it("during grace nothing is refused", async () => {
    // AC5
    await setSubscription(org, {
      status: "trialing",
      trialEndsAt: new Date(Date.now() - 3 * DAY),
    });
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(ctx.subscriptionStatus).toBe("grace");
    expect(
      await codeOf(
        updateProperty(ctx, { ...base, code: "LP-1", propertyId, name: "Grace House" }, deps),
      ),
    ).toBe("ok");
  });

  it.each([
    ["stored read_only", { status: "read_only" as const }],
    [
      "a trial past grace",
      { status: "trialing" as const, trialEndsAt: new Date(Date.now() - 10 * DAY) },
    ],
    [
      "a lapsed period",
      { status: "active" as const, currentPeriodEnd: new Date(Date.now() - 10 * DAY) },
    ],
    ["closed", { status: "closed" as const }],
  ])("%s: every write action → ORG_READ_ONLY, no row changes, reads work", async (_, sub) => {
    // AC5
    await setSubscription(org, sub);
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(["read_only", "closed"]).toContain(ctx.subscriptionStatus);
    const before = await counts(org);

    const writes = writeActions(ctx, fixtures);
    for (const [name, write] of Object.entries(writes)) {
      expect(await codeOf(write()), name).toBe("ORG_READ_ONLY");
    }

    expect(await counts(org)).toEqual(before);
    // Reads still work.
    expect((await listProperties(ctx, {}, deps)).properties.length).toBeGreaterThan(0);
    expect((await getProperty(ctx, { propertyId }, deps)).id).toBe(propertyId);
    // billing: the lists, the detail and the PDF still work.
    const { billed } = fixtures;
    const reading = billDeps(clockOn("2027-01-20"));
    const page = await listInvoices(ctx, {}, reading);
    expect(page.invoices.some((i) => i.id === billed.invoiceId)).toBe(true);
    expect((await getInvoice(ctx, { invoiceId: billed.invoiceId }, reading)).number).toBe(
      "INV-000001",
    );
    const storage = createLocalStorage({
      dir: tmpdir(),
      secret: "test-only-secret-0123456789abcdef-lapse",
    });
    const pdf = await invoicePdfUrl(ctx, { invoiceId: billed.invoiceId }, { ...reading, storage });
    expect(pdf.fileName).toBe("INV-000001.pdf");
    // payments: the lists and the receipt still work.
    expect(
      (await listPayments(ctx, {}, reading)).payments.some((p) => p.id === billed.paymentId),
    ).toBe(true);
    const receipt = await receiptPdfUrl(
      ctx,
      { paymentId: billed.paymentId },
      { ...reading, storage },
    );
    expect(receipt.fileName).toBe("RCT-000001.pdf");
    // bulk-import: the batch list, the batch page, its rows and its report still work.
    const reads = await importDeps();
    expect((await listImports(ctx, {}, reads)).batches.map((b) => b.id)).toContain(
      fixtures.importBatchId,
    );
    expect((await getImport(ctx, { batchId: fixtures.importBatchId }, reads)).canWrite).toBe(false);
    expect((await listImportRows(ctx, { batchId: fixtures.importBatchId }, reads)).total).toBe(1);
    expect(
      (await importReport(ctx, { batchId: fixtures.importBatchId }, reads)).bytes.length,
    ).toBeGreaterThan(10);
  });

  it("after a renewal writes work again", async () => {
    // AC5
    await setSubscription(org, {
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 30 * DAY),
    });
    const ctx = await ctxOf(org.ownerId, org.slug);
    expect(ctx.subscriptionStatus).toBe("active");
    expect(await codeOf(createProperty(ctx, { ...base, code: "LP-3" }, deps))).toBe("ok");
  });
});
