import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { AppError } from "@/server/errors";
import { createLocalStorage } from "@/server/files/local";
import type { FileStorage } from "@/server/files";
import { receiptPdfUrl, type ReceiptDeps } from "@/server/payments/receipt-url";
import { renderReceiptPdf } from "@/server/payments/receipt-pdf";
import { reversePayment } from "@/server/payments/reverse";
import { newPortalResident } from "../support/allocation";
import { codeOf, placeStay } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  adhoc,
  pay,
  payDeps,
  paySite,
  plantOnlinePayment,
  type PaySite,
} from "../support/payments";

/**
 * The receipt PDF (payments-and-ledger-02, AC8; F8.2, ADR-011): a presigned, attachment-named URL
 * for staff in scope and for the payment's own resident, rendered once from the snapshot and
 * stored privately, a reversed payment's own REVERSED-marked PDF, and one identical refusal for
 * everyone else (the invoice PDF's list).
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-receipts";

async function counting() {
  const local = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-rct-")), secret });
  const puts: string[] = [];
  const renders: { reversed: boolean }[] = [];
  const storage: FileStorage & typeof local = {
    ...local,
    putObject: async (input) => {
      puts.push(input.key);
      return local.putObject(input);
    },
  };
  const deps: ReceiptDeps = {
    ...payDeps(),
    storage,
    render: async (snapshot, options) => {
      renders.push({ reversed: options?.reversed === true });
      return renderReceiptPdf(snapshot, options);
    },
  };
  return { local, puts, renders, deps };
}

async function download(local: Awaited<ReturnType<typeof counting>>["local"], url: string) {
  const token = new URL(url, "http://x").searchParams.get("token")!;
  const served = await local.serveDownload(token);
  const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
    k: string;
  };
  return { served, key: claim.k };
}

interface Fixture {
  site: PaySite;
  resident: Awaited<ReturnType<typeof newPortalResident>>;
  paymentId: string;
  receipt: string;
}

async function fixture(label: string): Promise<Fixture> {
  const site = await paySite(label, 3);
  const resident = await newPortalResident(site.org, "Receipted");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2026-12-01",
  });
  await adhoc(site, resident.residentId, 1000, "2027-01-01");
  const paid = await pay(site, resident.residentId, 600);
  return { site, resident, paymentId: paid.paymentId, receipt: paid.receiptNumber };
}

const storedAt = async (f: Fixture) =>
  (
    await withTenant(
      f.site.org,
      (tx) =>
        tx.execute<{ pdf: string | null; reversed: string | null }>(
          sql`select pdf_stored_at::text as pdf, reversed_pdf_stored_at::text as reversed from payments where id = ${f.paymentId}`,
        ),
      database,
    )
  ).rows[0]!;

describe("receiptPdfUrl (AC8)", () => {
  // AC8
  it("gives an accountant in scope and the payment's own resident a URL to an RCT-….pdf attachment of %PDF bytes", async () => {
    const f = await fixture("rct-ok");
    const { local, deps } = await counting();
    for (const ctx of [f.site.accountant, f.resident.ctx, f.site.org.ownerCtx]) {
      const { url, fileName } = await receiptPdfUrl(ctx, { paymentId: f.paymentId }, deps);
      expect(fileName).toBe(`${f.receipt}.pdf`);
      const { served, key } = await download(local, url);
      expect(served).toMatchObject({
        fileName: `${f.receipt}.pdf`,
        contentType: "application/pdf",
      });
      expect(new TextDecoder().decode(served!.bytes.slice(0, 4))).toBe("%PDF");
      expect(key).toBe(`org/${f.site.org.orgId}/${f.paymentId}`);
    }
  });

  // AC8
  it("stores the object once, even for concurrent first calls, and the second call does not render again", async () => {
    const f = await fixture("rct-once");
    const { puts, renders, deps } = await counting();
    expect((await storedAt(f)).pdf).toBeNull();
    await Promise.all([
      receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, deps),
      receiptPdfUrl(f.resident.ctx, { paymentId: f.paymentId }, deps),
      receiptPdfUrl(f.site.org.ownerCtx, { paymentId: f.paymentId }, deps),
    ]);
    expect(puts).toEqual([`org/${f.site.org.orgId}/${f.paymentId}`]);
    expect(renders).toHaveLength(1);
    await receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, deps);
    expect(puts).toHaveLength(1);
    expect(renders).toHaveLength(1);
  });

  // AC8
  it("serves a reversed payment a different, REVERSED-marked PDF under another key", async () => {
    const f = await fixture("rct-reversed");
    const { local, puts, renders, deps } = await counting();
    const plain = await download(
      local,
      (await receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, deps)).url,
    );
    await reversePayment(
      f.site.accountant,
      { paymentId: f.paymentId, reason: "Bounced" },
      payDeps(),
    );
    const reversed = await download(
      local,
      (await receiptPdfUrl(f.resident.ctx, { paymentId: f.paymentId }, deps)).url,
    );
    expect(renders.map((r) => r.reversed)).toEqual([false, true]);
    expect(reversed.key).not.toBe(plain.key);
    expect(reversed.key.startsWith(`org/${f.site.org.orgId}/`)).toBe(true);
    expect(Buffer.from(reversed.served!.bytes).equals(Buffer.from(plain.served!.bytes))).toBe(
      false,
    );
    expect(puts).toHaveLength(2);
    const marks = await storedAt(f);
    expect([marks.pdf, marks.reversed].every((v) => v !== null)).toBe(true);
    await receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, deps);
    expect(puts).toHaveLength(2);
  });

  // AC8
  it("a pending or failed payment has no receipt: NOT_FOUND", async () => {
    const f = await fixture("rct-nonum");
    const { deps } = await counting();
    const pending = randomUUID();
    await withTenant(
      f.site.org,
      (tx) =>
        tx.execute(sql`
          insert into payments (id, org_id, property_id, resident_id, method, provider, status,
            amount_paise, expires_at, idempotency_key)
          values (${pending}, ${f.site.org.orgId}, ${f.site.propertyId}, ${f.resident.residentId},
            'online', 'simulated', 'pending', 5000, now() + interval '1 hour', ${randomUUID()})`),
      database,
    );
    expect(await codeOf(receiptPdfUrl(f.site.accountant, { paymentId: pending }, deps))).toBe(
      "NOT_FOUND",
    );
    await withTenant(
      f.site.org,
      (tx) => tx.execute(sql`update payments set status = 'failed' where id = ${pending}`),
      database,
    );
    expect(await codeOf(receiptPdfUrl(f.site.accountant, { paymentId: pending }, deps))).toBe(
      "NOT_FOUND",
    );
  });

  // AC8
  it("refuses every other caller with the same NOT_FOUND: a warden, maintenance, another organisation, a scope miss, another resident, an unknown id", async () => {
    const f = await fixture("rct-refuse");
    const { puts, deps } = await counting();
    const warden = await newStaff(f.site.org, "warden", "all");
    const maintenance = await newStaff(f.site.org, "maintenance", "all");
    const outsideScope = await newStaff(f.site.org, "accountant", []);
    const stranger = await fixture("rct-refuse2");
    const otherResident = await newPortalResident(f.site.org, "Other");
    const callers = [
      warden.ctx,
      maintenance.ctx,
      outsideScope.ctx,
      stranger.site.org.ownerCtx,
      stranger.site.accountant,
      otherResident.ctx,
    ];
    const errors: AppError[] = [];
    for (const ctx of callers) {
      const error = await receiptPdfUrl(ctx, { paymentId: f.paymentId }, deps).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(AppError);
      errors.push(error as AppError);
    }
    for (const bad of [randomUUID(), "not-a-uuid"]) {
      const error = await receiptPdfUrl(f.site.accountant, { paymentId: bad }, deps).then(
        () => null,
        (e: unknown) => e,
      );
      errors.push(error as AppError);
    }
    expect(new Set(errors.map((e) => `${e.code}|${e.message}`))).toEqual(
      new Set(["NOT_FOUND|We couldn't find that."]),
    );
    expect(puts).toEqual([]);
    expect((await storedAt(f)).pdf).toBeNull();
  });

  // AC8
  it("answers INTERNAL when storing fails, records nothing, and succeeds when retried", async () => {
    const f = await fixture("rct-fail");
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
      await codeOf(receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, flakyDeps)),
    ).toBe("INTERNAL");
    expect((await storedAt(f)).pdf).toBeNull();
    failing = false;
    expect(
      await codeOf(receiptPdfUrl(f.site.accountant, { paymentId: f.paymentId }, flakyDeps)),
    ).toBe("ok");
    expect(puts).toHaveLength(1);
  });

  // AC8: an online payment's receipt works too.
  it("renders an online payment's receipt", async () => {
    const f = await fixture("rct-online");
    const { local, deps } = await counting();
    const { payResident } = await import("../support/payments");
    const other = await payResident(f.site, 1);
    await adhoc(f.site, other.residentId, 700, "2027-01-01");
    const online = await plantOnlinePayment(f.site, other.residentId, 700);
    const { url } = await receiptPdfUrl(f.site.accountant, { paymentId: online }, deps);
    const { served } = await download(local, url);
    expect(new TextDecoder().decode(served!.bytes.slice(0, 4))).toBe("%PDF");
  });
});
