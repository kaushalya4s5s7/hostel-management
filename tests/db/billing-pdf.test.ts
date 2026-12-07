import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { voidInvoice } from "@/server/billing";
import { invoicePdfUrl, type PdfDeps } from "@/server/billing/invoice-pdf";
import { renderInvoicePdf } from "@/server/billing/pdf";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createLocalStorage } from "@/server/files/local";
import type { FileStorage } from "@/server/files";
import { adminDatabaseUrl } from "../support/database";
import { newPortalResident } from "../support/allocation";
import {
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";

/**
 * The invoice PDF (billing-06, AC20; F7.3, ADR-011): a presigned, attachment-named URL for staff
 * in scope and for the invoice's own resident, rendered once from the snapshot and stored
 * privately, a void invoice's own VOID-marked PDF, and one identical refusal for everyone else.
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-billing-pdf";

/** Local storage that counts writes, and a renderer that counts renders. */
async function counting() {
  const local = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-pdf-")), secret });
  const puts: string[] = [];
  const renders: { void: boolean; name: string }[] = [];
  const storage: FileStorage & typeof local = {
    ...local,
    putObject: async (input) => {
      puts.push(input.key);
      return local.putObject(input);
    },
  };
  const deps: PdfDeps = {
    ...billDeps(clockOn("2027-01-20")),
    storage,
    render: async (snapshot, options) => {
      renders.push({ void: options?.void === true, name: snapshot.resident.name });
      return renderInvoicePdf(snapshot, options);
    },
  };
  return { local, puts, renders, deps };
}

/** The bytes and file name behind a presigned URL. */
async function download(local: Awaited<ReturnType<typeof counting>>["local"], url: string) {
  const token = new URL(url, "http://x").searchParams.get("token")!;
  const served = await local.serveDownload(token);
  const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
    k: string;
  };
  return { served, key: claim.k };
}

interface Fixture {
  site: Site;
  accountant: Awaited<ReturnType<typeof newStaff>>;
  resident: Awaited<ReturnType<typeof newPortalResident>>;
  invoiceId: string;
  number: string;
}

async function fixture(label: string): Promise<Fixture> {
  const site = await billingSite(label, { beds: 3 });
  const resident = await newPortalResident(site.org, "Invoiced");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2027-01-01",
    depositPaise: 200_000,
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const accountant = await newStaff(site.org, "accountant", [site.propertyId]);
  const invoice = (await invoicesOf(site.org, resident.residentId)).find(
    (i) => i.kind === "cycle",
  )!;
  return { site, accountant, resident, invoiceId: invoice.id, number: invoice.number };
}

const storedAt = async (site: Site, invoiceId: string) =>
  (
    await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ pdf: string | null; voided: string | null }>(
          sql`select pdf_stored_at::text as pdf, void_pdf_stored_at::text as voided from invoices where id = ${invoiceId}`,
        ),
      database,
    )
  ).rows[0]!;

describe("invoicePdfUrl (AC20)", () => {
  // AC20
  it("gives an accountant in scope and the invoice's own resident a URL to an INV-….pdf attachment of %PDF bytes", async () => {
    const f = await fixture("pdf-ok");
    const { local, deps } = await counting();
    for (const ctx of [f.accountant.ctx, f.resident.ctx, f.site.org.ownerCtx]) {
      const { url, fileName } = await invoicePdfUrl(ctx, { invoiceId: f.invoiceId }, deps);
      expect(fileName).toBe(`${f.number}.pdf`);
      const { served, key } = await download(local, url);
      expect(served).toMatchObject({ fileName: `${f.number}.pdf`, contentType: "application/pdf" });
      expect(new TextDecoder().decode(served!.bytes.slice(0, 4))).toBe("%PDF");
      // The key is derived from the invoice id, under the organisation's prefix.
      expect(key).toBe(`org/${f.site.org.orgId}/${f.invoiceId}`);
    }
    // The URL lives 60 seconds.
    const { url } = await invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps);
    const claim = JSON.parse(
      Buffer.from(
        new URL(url, "http://x").searchParams.get("token")!.split(".")[0]!,
        "base64url",
      ).toString(),
    ) as { e: number };
    expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
    expect(claim.e - Date.now()).toBeGreaterThan(50_000);
  });

  // AC20
  it("stores the object once, even for two concurrent first calls, and the second call does not render again", async () => {
    const f = await fixture("pdf-once");
    const { puts, renders, deps } = await counting();
    expect((await storedAt(f.site, f.invoiceId)).pdf).toBeNull();
    await Promise.all([
      invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps),
      invoicePdfUrl(f.resident.ctx, { invoiceId: f.invoiceId }, deps),
      invoicePdfUrl(f.site.org.ownerCtx, { invoiceId: f.invoiceId }, deps),
    ]);
    expect(puts).toEqual([`org/${f.site.org.orgId}/${f.invoiceId}`]);
    expect(renders).toHaveLength(1);
    expect((await storedAt(f.site, f.invoiceId)).pdf).not.toBeNull();
    await invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps);
    expect(puts).toHaveLength(1);
    expect(renders).toHaveLength(1);
  });

  // AC20
  it("draws from the snapshot: a name changed afterwards does not reach the PDF", async () => {
    const f = await fixture("pdf-snapshot");
    const { renders, deps } = await counting();
    const before = (await invoicesOf(f.site.org, f.resident.residentId)).find(
      (i) => i.id === f.invoiceId,
    )!;
    const issuedName = (before.snapshot as { resident: { name: string } }).resident.name;
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      await admin.query("update residents set full_name = 'Renamed Person' where id = $1", [
        f.resident.residentId,
      ]);
    } finally {
      await admin.end();
    }
    await invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps);
    expect(renders[0]!.name).toBe(issuedName);
    expect(renders[0]!.name).not.toBe("Renamed Person");
  });

  // AC20
  it("serves a void invoice a different, VOID-marked PDF under another key", async () => {
    const f = await fixture("pdf-void");
    const { local, puts, renders, deps } = await counting();
    const plain = await download(
      local,
      (await invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps)).url,
    );
    await voidInvoice(
      f.site.org.ownerCtx,
      { invoiceId: f.invoiceId, reason: "Entered twice" },
      billDeps(clockOn("2027-01-21")),
    );
    const voided = await download(
      local,
      (await invoicePdfUrl(f.resident.ctx, { invoiceId: f.invoiceId }, deps)).url,
    );
    expect(renders.map((r) => r.void)).toEqual([false, true]);
    expect(voided.key).not.toBe(plain.key);
    expect(voided.key.startsWith(`org/${f.site.org.orgId}/`)).toBe(true);
    expect(Buffer.from(voided.served!.bytes).equals(Buffer.from(plain.served!.bytes))).toBe(false);
    expect(new TextDecoder().decode(voided.served!.bytes.slice(0, 4))).toBe("%PDF");
    expect(puts).toHaveLength(2);
    const marks = await storedAt(f.site, f.invoiceId);
    expect([marks.pdf, marks.voided].every((v) => v !== null)).toBe(true);
    // Again: both are reused.
    await invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, deps);
    expect(puts).toHaveLength(2);
  });

  // AC20
  it("refuses every other caller with the same NOT_FOUND: a warden, maintenance, another organisation, a scope miss, another resident, an unknown id", async () => {
    const f = await fixture("pdf-refuse");
    const { puts, deps } = await counting();
    const warden = await newStaff(f.site.org, "warden", "all");
    const maintenance = await newStaff(f.site.org, "maintenance", "all");
    const outsideScope = await newStaff(f.site.org, "accountant", []);
    const stranger = await fixture("pdf-refuse2");
    const otherResident = await newPortalResident(f.site.org, "Other");
    const callers = [
      warden.ctx,
      maintenance.ctx,
      outsideScope.ctx,
      stranger.site.org.ownerCtx,
      stranger.accountant.ctx,
      otherResident.ctx,
    ];
    const errors: AppError[] = [];
    for (const ctx of callers) {
      const error = await invoicePdfUrl(ctx, { invoiceId: f.invoiceId }, deps).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(AppError);
      errors.push(error as AppError);
    }
    for (const bad of [randomUUID(), "not-a-uuid"]) {
      const error = await invoicePdfUrl(f.accountant.ctx, { invoiceId: bad }, deps).then(
        () => null,
        (e: unknown) => e,
      );
      errors.push(error as AppError);
    }
    expect(new Set(errors.map((e) => `${e.code}|${e.message}`))).toEqual(
      new Set(["NOT_FOUND|We couldn't find that."]),
    );
    // Nothing was rendered or stored for any of them.
    expect(puts).toEqual([]);
    expect((await storedAt(f.site, f.invoiceId)).pdf).toBeNull();
  });

  // AC20: reads keep working in a read-only organisation.
  it("still works for a read-only organisation (a read permission)", async () => {
    const f = await fixture("pdf-ro");
    const { deps } = await counting();
    const ctx = { ...f.accountant.ctx, subscriptionStatus: "read_only" as const };
    expect(await codeOf(invoicePdfUrl(ctx, { invoiceId: f.invoiceId }, deps))).toBe("ok");
  });

  // AC20: a failed write records nothing, and the next download tries again.
  it("answers INTERNAL when the storage write fails, records nothing, and succeeds when retried", async () => {
    const f = await fixture("pdf-fail");
    const { local, puts, deps } = await counting();
    let failing = true;
    const flaky: FileStorage = {
      ...local,
      putObject: async (input) => {
        if (failing) throw new Error("bucket unavailable");
        puts.push(input.key);
        return local.putObject(input);
      },
    };
    const flakyDeps = { ...deps, storage: flaky };
    expect(
      await codeOf(invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, flakyDeps)),
    ).toBe("INTERNAL");
    expect((await storedAt(f.site, f.invoiceId)).pdf).toBeNull();
    failing = false;
    expect(
      await codeOf(invoicePdfUrl(f.accountant.ctx, { invoiceId: f.invoiceId }, flakyDeps)),
    ).toBe("ok");
    expect(puts).toHaveLength(1);
    expect((await storedAt(f.site, f.invoiceId)).pdf).not.toBeNull();
  });
});
