import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import {
  authorizeEvidenceDownload,
  confirmSettlementEvidenceUpload,
  prepareSettlement,
  requestSettlementEvidenceUpload,
  settlementForStay,
} from "@/server/settlement";
import { newPortalResident } from "../support/allocation";
import { codeOf, database, newStaff, pool } from "../support/inventory";
import {
  at,
  auditRows,
  ITEMS,
  leaver,
  settleSite,
  settlementsOfStay,
  type SettleSite,
} from "../support/settlement";
import { billingSite } from "../support/billing";

/**
 * Evidence files of a settlement (checkout-and-settlement-03, AC9) against the real database and
 * the local storage backend: types, size, magic numbers, the 20-file limit, idempotent confirm,
 * evidence on a deduction, and the authorised download (one refusal for everyone else).
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-settlement-evidence";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0]);
const HTML = new TextEncoder().encode("<html><body>not a png</body></html>");

let storage: ReturnType<typeof createLocalStorage>;
let deps: ReturnType<typeof at> & { storage: typeof storage };
let site: SettleSite;
let stayId: string;
let settlementId: string;
let residentCtx: Awaited<ReturnType<typeof newPortalResident>>["ctx"];

beforeAll(async () => {
  storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-evidence-")), secret });
  const base = at("2027-01-20");
  deps = {
    ...base,
    limits: { ...base.limits, MAX_UPLOAD_BYTES: 5_242_880 },
    storage,
  } as typeof deps;
  site = await settleSite("evid");
  const portal = await newPortalResident(site.org, "Evidence Resident");
  residentCtx = portal.ctx;
  ({ stayId } = await leaver(site, { residentId: portal.residentId }));
  await prepareSettlement(
    site.warden.ctx,
    { stayId, inspection: { items: ITEMS }, deductions: [] },
    deps,
  );
  settlementId = (await settlementsOfStay(site.org, stayId))[0]!.id;
});

/** The browser's part: request, send the bytes to storage, return the document id. */
async function stored(bytes: Uint8Array, contentType: string, id = settlementId) {
  const asked = await requestSettlementEvidenceUpload(
    site.warden.ctx,
    { settlementId: id, fileName: "photo.png", contentType, sizeBytes: bytes.length },
    deps,
  );
  await storage.acceptUpload(asked.upload.fields.token!, contentType, bytes);
  return asked.documentId;
}

async function evidence(bytes = PNG, contentType = "image/png") {
  const documentId = await stored(bytes, contentType);
  await confirmSettlementEvidenceUpload(site.warden.ctx, { documentId }, deps);
  return documentId;
}

describe("uploads (AC9)", () => {
  // AC9
  it("a PNG writes an evidence document and one audit row; confirming twice is a no-op", async () => {
    const documentId = await stored(PNG, "image/png");
    await confirmSettlementEvidenceUpload(site.warden.ctx, { documentId }, deps);
    await confirmSettlementEvidenceUpload(site.warden.ctx, { documentId }, deps);
    const rows = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute<{ owner_type: string; kind: string; status: string }>(
            sql`select owner_type, kind, status from documents where id = ${documentId}`,
          )
        ).rows,
      database,
    );
    expect(rows[0]).toEqual({ owner_type: "settlement", kind: "evidence", status: "uploaded" });
    expect(
      (await auditRows(site.org, "settlement.evidence_added", settlementId)).filter(
        (r) => (r.after as { documentId?: string } | null)?.documentId === documentId,
      ),
    ).toHaveLength(1);
  });

  // AC9
  it("refuses a GIF, an oversized file and bytes that are not what they say", async () => {
    const ask = (contentType: string, sizeBytes: number) =>
      requestSettlementEvidenceUpload(
        site.warden.ctx,
        { settlementId, fileName: "x", contentType, sizeBytes },
        deps,
      );
    expect(await codeOf(ask("image/gif", 10))).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(await codeOf(ask("image/png", 5_242_881))).toBe("FILE_TOO_LARGE");
    const fake = await stored(HTML, "image/png");
    expect(
      await codeOf(confirmSettlementEvidenceUpload(site.warden.ctx, { documentId: fake }, deps)),
    ).toBe("UPLOAD_MISMATCH");
    const gif = await stored(GIF, "image/png");
    expect(
      await codeOf(confirmSettlementEvidenceUpload(site.warden.ctx, { documentId: gif }, deps)),
    ).toBe("UPLOAD_MISMATCH");
    const missing = await requestSettlementEvidenceUpload(
      site.warden.ctx,
      { settlementId, fileName: "x", contentType: "image/png", sizeBytes: 10 },
      deps,
    );
    expect(
      await codeOf(
        confirmSettlementEvidenceUpload(site.warden.ctx, { documentId: missing.documentId }, deps),
      ),
    ).toBe("UPLOAD_MISSING");
  });

  // AC9
  it("accepts 20 files and refuses the 21st with TOO_MANY_FILES", async () => {
    const other = await leaver(site);
    await prepareSettlement(
      site.warden.ctx,
      { stayId: other.stayId, inspection: { items: ITEMS }, deductions: [] },
      deps,
    );
    const id = (await settlementsOfStay(site.org, other.stayId))[0]!.id;
    for (let i = 0; i < 20; i++) {
      const documentId = await stored(PNG, "image/png", id);
      await confirmSettlementEvidenceUpload(site.warden.ctx, { documentId }, deps);
    }
    expect(
      await codeOf(
        requestSettlementEvidenceUpload(
          site.warden.ctx,
          { settlementId: id, fileName: "x", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("TOO_MANY_FILES");
  });

  // AC9
  it("an evidence file attaches to a deduction of its own settlement", async () => {
    const documentId = await evidence();
    await prepareSettlement(
      site.warden.ctx,
      {
        stayId,
        inspection: { items: ITEMS },
        deductions: [
          {
            category: "damage",
            description: "Chair",
            amountPaise: 150_000,
            evidenceDocumentId: documentId,
          },
        ],
      },
      deps,
    );
    const view = await settlementForStay(site.warden.ctx, { stayId }, deps);
    expect(view!.deductions[0]!.evidenceDocumentId).toBe(documentId);
  });

  // AC9
  it("only staff with checkout.manage upload", async () => {
    const accountant = site.accountant;
    expect(
      await codeOf(
        requestSettlementEvidenceUpload(
          accountant,
          { settlementId, fileName: "x", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("authorised download (AC9)", () => {
  async function setStatus(status: string) {
    await withTenant(
      site.org,
      (tx) => tx.execute(sql`update settlements set status = ${status} where id = ${settlementId}`),
      database,
    );
  }

  // AC9
  it("redirects a warden in scope, and the resident only once the settlement is submitted", async () => {
    const documentId = await evidence();
    const ok = await authorizeEvidenceDownload(site.warden.ctx, documentId, deps);
    expect(ok.url).toContain("token=");
    expect(await codeOf(authorizeEvidenceDownload(residentCtx, documentId, deps))).toBe(
      "NOT_FOUND",
    );
    await setStatus("pending_approval");
    expect((await authorizeEvidenceDownload(residentCtx, documentId, deps)).url).toContain(
      "token=",
    );
  });

  // AC9
  it("is one NOT_FOUND for everyone else", async () => {
    const documentId = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute<{ id: string }>(
            sql`select id from documents where owner_id = ${settlementId} and status = 'uploaded' limit 1`,
          )
        ).rows[0]!.id,
      database,
    );
    const maintenance = await newStaff(site.org, "maintenance");
    const outside = await newStaff(site.org, "warden", []);
    const stranger = await newPortalResident(site.org, "Stranger");
    const foreign = await billingSite("evid-other");
    for (const ctx of [
      maintenance.ctx,
      outside.ctx,
      stranger.ctx,
      foreign.org.ownerCtx,
      { ...site.warden.ctx, support: { until: new Date(Date.now() + 60_000) } },
    ]) {
      expect(await codeOf(authorizeEvidenceDownload(ctx, documentId, deps))).toBe("NOT_FOUND");
    }
    expect(
      await codeOf(authorizeEvidenceDownload(site.warden.ctx, crypto.randomUUID(), deps)),
    ).toBe("NOT_FOUND");
    expect(await codeOf(authorizeEvidenceDownload(site.warden.ctx, "not-a-uuid", deps))).toBe(
      "NOT_FOUND",
    );
    // A pending upload is not served.
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update documents set status = 'pending_upload' where id = ${documentId}`),
      database,
    );
    expect(await codeOf(authorizeEvidenceDownload(site.warden.ctx, documentId, deps))).toBe(
      "NOT_FOUND",
    );
  });
});
