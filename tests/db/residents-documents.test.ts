import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { createProperty } from "@/server/inventory/properties";
import {
  authorizeDownload,
  confirmUpload,
  listDocuments,
  requestUpload,
} from "@/server/residents/documents";
import { createResident, getResident } from "@/server/residents/residents";
import { setVerificationStatus } from "@/server/residents/verification";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";

/**
 * Documents and verification against the real database and the local storage backend
 * (residents-03): AC4 (type and size refused up front, magic-number check, missing object,
 * idempotent confirm), AC5 (download access, 60 second attachment URL, document.viewed),
 * AC6 (verify and reject are owner/admin only, audited, a new ID returns to pending).
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-docs";
const MAX = 1000;
let storage: ReturnType<typeof createLocalStorage>;
let deps: {
  database: typeof database;
  storage: typeof storage;
  limits: { PAGE_SIZE: number; MAX_PAGE_SIZE: number; MAX_UPLOAD_BYTES: number };
};

const PDF = new TextEncoder().encode("%PDF-1.4 sample");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const HTML = new TextEncoder().encode("<html><body>not a png</body></html>");

beforeAll(async () => {
  storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-docs-")), secret });
  deps = {
    database,
    storage,
    limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: MAX },
  };
});

type Ctx = Org["ownerCtx"];

async function resident(ctx: Ctx, phone: string, preferredPropertyId?: string) {
  return (
    await createResident(
      ctx,
      {
        fullName: `Doc Resident ${phone}`,
        phone,
        ...(preferredPropertyId ? { preferredPropertyId } : {}),
      },
      deps,
    )
  ).residentId;
}

/** The browser's part: request, send the bytes to storage, return the document id. */
async function stored(
  ctx: Ctx,
  residentId: string,
  kind: "id_proof" | "agreement" | "photo",
  bytes: Uint8Array,
  contentType: string,
) {
  const ticket = await requestUpload(
    ctx,
    { residentId, kind, fileName: "scan.png", contentType, sizeBytes: bytes.length },
    deps,
  );
  await storage.acceptUpload(ticket.upload.fields.token!, contentType, bytes);
  return ticket.documentId;
}

async function auditCount(orgId: string, action: string, entityId?: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log
             where org_id = ${orgId} and action = ${action}
               and (${entityId ?? null}::text is null or entity_id = ${entityId ?? null})`,
      ),
    database,
  );
  return rows[0]!.n;
}

describe("uploads (AC4)", () => {
  let org: Org;
  let residentId: string;
  beforeAll(async () => {
    org = await newOrg("docs4");
    residentId = await resident(org.ownerCtx, "9100000001");
  });

  it("refuses a disallowed type or a size over the limit before storing anything", async () => {
    const base = { residentId, kind: "agreement" as const, fileName: "a.html", sizeBytes: 10 };
    expect(
      await codeOf(requestUpload(org.ownerCtx, { ...base, contentType: "text/html" }, deps)),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(
      await codeOf(
        requestUpload(
          org.ownerCtx,
          { ...base, contentType: "image/png", sizeBytes: MAX + 1 },
          deps,
        ),
      ),
    ).toBe("FILE_TOO_LARGE");
    expect(
      await fieldErrorsOf(
        requestUpload(
          org.ownerCtx,
          { ...base, contentType: "image/png", sizeBytes: MAX + 1 },
          deps,
        ),
      ),
    ).toEqual(["sizeBytes"]);
    expect(await listDocuments(org.ownerCtx, { residentId }, deps)).toEqual([]);
  });

  it("stores under org/<orgId>/<uuid>, never with the file name", async () => {
    const id = await stored(org.ownerCtx, residentId, "photo", PNG, "image/png");
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ storage_key: string }>(
          sql`select storage_key from documents where id = ${id}`,
        ),
      database,
    );
    expect(rows[0]!.storage_key).toMatch(new RegExp(`^org/${org.orgId}/[0-9a-f-]{36}$`));
    expect(rows[0]!.storage_key).not.toContain("scan");
  });

  it("refuses a .png that is really HTML, and an object that was never uploaded", async () => {
    const fake = await stored(org.ownerCtx, residentId, "agreement", HTML, "image/png");
    expect(await codeOf(confirmUpload(org.ownerCtx, { documentId: fake }, deps))).toBe(
      "UPLOAD_MISMATCH",
    );
    const ticket = await requestUpload(
      org.ownerCtx,
      {
        residentId,
        kind: "agreement",
        fileName: "x.pdf",
        contentType: "application/pdf",
        sizeBytes: 5,
      },
      deps,
    );
    expect(await codeOf(confirmUpload(org.ownerCtx, { documentId: ticket.documentId }, deps))).toBe(
      "UPLOAD_MISSING",
    );
    // Neither is listed: a pending upload is not a file.
    const listed = await listDocuments(org.ownerCtx, { residentId }, deps);
    expect(listed.map((d) => d.id)).not.toContain(fake);
    expect(listed.map((d) => d.id)).not.toContain(ticket.documentId);
  });

  it("marks an accepted file uploaded, linked to the resident, and confirm is idempotent", async () => {
    const id = await stored(org.ownerCtx, residentId, "agreement", PDF, "application/pdf");
    const first = await confirmUpload(org.ownerCtx, { documentId: id }, deps);
    const second = await confirmUpload(org.ownerCtx, { documentId: id }, deps);
    expect(first).toEqual({ documentId: id, status: "uploaded" });
    expect(second).toEqual(first);
    expect(await auditCount(org.orgId, "document.uploaded", id)).toBe(1);
    const listed = await listDocuments(org.ownerCtx, { residentId }, deps);
    expect(listed.find((d) => d.id === id)).toMatchObject({
      kind: "agreement",
      status: "uploaded",
    });
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    expect(detail.timeline.map((t) => t.action)).toContain("document.uploaded");
  });

  it("another organisation's owner can't request or confirm for this resident", async () => {
    const other = await newOrg("docs4-other");
    expect(
      await codeOf(
        requestUpload(
          other.ownerCtx,
          { residentId, kind: "photo", fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    const id = await stored(org.ownerCtx, residentId, "photo", PNG, "image/png");
    expect(await codeOf(confirmUpload(other.ownerCtx, { documentId: id }, deps))).toBe("NOT_FOUND");
  });
});

describe("downloads (AC5)", () => {
  let org: Org;
  let residentId: string;
  let idDoc: string;
  let agreement: string;
  beforeAll(async () => {
    org = await newOrg("docs5");
    residentId = await resident(org.ownerCtx, "9100000002");
    idDoc = await stored(org.ownerCtx, residentId, "id_proof", PNG, "image/png");
    await confirmUpload(org.ownerCtx, { documentId: idDoc }, deps);
    agreement = await stored(org.ownerCtx, residentId, "agreement", PDF, "application/pdf");
    await confirmUpload(org.ownerCtx, { documentId: agreement }, deps);
  });

  it("gives an authorised owner a 60 second attachment URL and audits an ID view", async () => {
    const before = await auditCount(org.orgId, "document.viewed", idDoc);
    const { url } = await authorizeDownload(org.ownerCtx, idDoc, deps);
    expect(url).toContain("/api/dev-storage/download?token=");
    const token = new URL(url, "http://x").searchParams.get("token")!;
    const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
      e: number;
    };
    expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
    expect(claim.e - Date.now()).toBeGreaterThan(50_000);
    const file = await storage.serveDownload(token);
    expect(file).toMatchObject({ fileName: "scan.png", contentType: "image/png" });
    expect(await auditCount(org.orgId, "document.viewed", idDoc)).toBe(before + 1);
  });

  it("does not audit a view of a document that is not an ID proof", async () => {
    await authorizeDownload(org.ownerCtx, agreement, deps);
    expect(await auditCount(org.orgId, "document.viewed", agreement)).toBe(0);
  });

  it("is a 404 for a warden asking for an ID proof, who may still open the agreement", async () => {
    const warden = await newStaff(org, "warden");
    expect(await codeOf(authorizeDownload(warden.ctx, idDoc, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeDownload(warden.ctx, agreement, deps))).toBe("ok");
    // The warden's list shows that an ID exists, without its name or a link.
    const listed = await listDocuments(warden.ctx, { residentId }, deps);
    expect(listed.find((d) => d.id === idDoc)).toMatchObject({
      fileName: null,
      canDownload: false,
    });
    expect(listed.find((d) => d.id === agreement)).toMatchObject({ canDownload: true });
  });

  it("is a 404 for another organisation's owner and for maintenance", async () => {
    const other = await newOrg("docs5-other");
    expect(await codeOf(authorizeDownload(other.ownerCtx, idDoc, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeDownload(other.ownerCtx, agreement, deps))).toBe("NOT_FOUND");
    const maintenance = await newStaff(org, "maintenance");
    expect(await codeOf(authorizeDownload(maintenance.ctx, agreement, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeDownload(org.ownerCtx, "not-a-uuid", deps))).toBe("NOT_FOUND");
  });

  it("is a 404 for a warden scoped away from the resident's property", async () => {
    const p1 = (
      await createProperty(
        org.ownerCtx,
        { name: "Docs P1", code: "DP1", address: "1 Road", mode: "pg" },
        inventoryDeps,
      )
    ).propertyId;
    const scoped = await resident(org.ownerCtx, "9100000003", p1);
    const doc = await stored(org.ownerCtx, scoped, "agreement", PDF, "application/pdf");
    await confirmUpload(org.ownerCtx, { documentId: doc }, deps);
    const elsewhere = await newStaff(org, "warden", []);
    expect(await codeOf(authorizeDownload(elsewhere.ctx, doc, deps))).toBe("NOT_FOUND");
    const inScope = await newStaff(org, "warden", [p1]);
    expect(await codeOf(authorizeDownload(inScope.ctx, doc, deps))).toBe("ok");
  });
});

describe("verification (AC6)", () => {
  let org: Org;
  let residentId: string;
  beforeAll(async () => {
    org = await newOrg("docs6");
    residentId = await resident(org.ownerCtx, "9100000004");
  });

  async function auditRow(action: string) {
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ reason: string | null; before: unknown; after: unknown; actor_role: string }>(
          sql`select reason, before, after, actor_role from audit_log
               where org_id = ${org.orgId} and action = ${action} and entity_id = ${residentId}
               order by id desc limit 1`,
        ),
      database,
    );
    return rows[0];
  }

  it("is owner and admin only; a warden, an accountant and maintenance are FORBIDDEN", async () => {
    for (const role of ["warden", "accountant", "maintenance"] as const) {
      const member = await newStaff(org, role);
      expect(
        await codeOf(setVerificationStatus(member.ctx, { residentId, status: "verified" }, deps)),
      ).toBe("FORBIDDEN");
    }
    const admin = await newStaff(org, "admin");
    expect(
      await codeOf(setVerificationStatus(admin.ctx, { residentId, status: "verified" }, deps)),
    ).toBe("ok");
  });

  it("needs a reason to reject, and audits before and after with the reason", async () => {
    expect(
      await fieldErrorsOf(
        setVerificationStatus(org.ownerCtx, { residentId, status: "rejected" }, deps),
      ),
    ).toEqual(["reason"]);
    await setVerificationStatus(
      org.ownerCtx,
      { residentId, status: "rejected", reason: "Photo is blurred" },
      deps,
    );
    const row = await auditRow("resident.verification_changed");
    expect(row).toMatchObject({
      reason: "Photo is blurred",
      before: { verificationStatus: "verified" },
      after: { verificationStatus: "rejected" },
      actor_role: "owner",
    });
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    expect(detail).toMatchObject({
      verificationStatus: "rejected",
      verificationReason: "Photo is blurred",
    });
  });

  it("sets a rejected resident back to pending on a new ID upload, but not on other files", async () => {
    const photo = await stored(org.ownerCtx, residentId, "photo", PNG, "image/png");
    await confirmUpload(org.ownerCtx, { documentId: photo }, deps);
    expect((await getResident(org.ownerCtx, { residentId }, deps)).verificationStatus).toBe(
      "rejected",
    );
    const id = await stored(org.ownerCtx, residentId, "id_proof", PNG, "image/png");
    await confirmUpload(org.ownerCtx, { documentId: id }, deps);
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    expect(detail).toMatchObject({ verificationStatus: "pending", verificationReason: null });
  });

  it("another organisation's owner can't verify this resident", async () => {
    const other = await newOrg("docs6-other");
    expect(
      await codeOf(setVerificationStatus(other.ownerCtx, { residentId, status: "verified" }, deps)),
    ).toBe("NOT_FOUND");
  });
});
