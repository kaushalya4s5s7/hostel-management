import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import {
  authorizeDownload,
  confirmUpload,
  listDocuments,
  requestUpload,
} from "@/server/residents/documents";
import { setVerificationStatus } from "@/server/residents/verification";
import { placeStay } from "../support/billing";
import { codeOf, database, pool, setSubscription } from "../support/inventory";
import { newResidentAccount, newSite, type Site } from "../support/maintenance";

/**
 * The resident's own documents (resident-portal-03, AC8, A143 [added]): list with status, download
 * through a 60 second attachment URL, the ID proof's view audited, every other record a 404.
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-portaldocs";
const MAX = 1000;
let storage: ReturnType<typeof createLocalStorage>;
let deps: {
  database: typeof database;
  storage: typeof storage;
  limits: { PAGE_SIZE: number; MAX_PAGE_SIZE: number; MAX_UPLOAD_BYTES: number };
};
let site: Site;
let other: Site;

const PDF = new TextEncoder().encode("%PDF-1.4 sample");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

beforeAll(async () => {
  storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-pdocs-")), secret });
  deps = {
    database,
    storage,
    limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: MAX },
  };
  site = await newSite("portaldocs");
  other = await newSite("portaldocsother");
  await setSubscription(site.org, { status: "active", currentPeriodEnd: null });
});

type Account = Awaited<ReturnType<typeof newResidentAccount>>;

/** The browser's part: request as the caller, send the bytes, confirm. */
async function upload(
  ctx: Ctx | Site["org"]["ownerCtx"],
  residentId: string,
  kind: "id_proof" | "agreement" | "photo",
  confirm = true,
  fileName = "scan.png",
) {
  const bytes = kind === "agreement" ? PDF : PNG;
  const contentType = kind === "agreement" ? "application/pdf" : "image/png";
  const ticket = await requestUpload(
    ctx,
    { residentId, kind, fileName, contentType, sizeBytes: bytes.length },
    deps,
  );
  await storage.acceptUpload(ticket.upload.fields.token!, contentType, bytes);
  if (confirm) await confirmUpload(ctx, { documentId: ticket.documentId }, deps);
  return ticket.documentId;
}

async function viewedCount(orgId: string, documentId: string) {
  const { rows } = await withTenant(
    { orgId },
    (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log
             where action = 'document.viewed' and entity_id = ${documentId}`,
      ),
    database,
  );
  return rows[0]!.n;
}

describe("a resident's own documents (AC8)", () => {
  let asha: Account;
  let agreement: string;
  let idProof: string;
  let photo: string;
  let pending: string;

  beforeAll(async () => {
    asha = await newResidentAccount(site.org, site.p1, "Asha Docs");
    agreement = await upload(asha.ctx, asha.residentId, "agreement", true, "agreement.pdf");
    idProof = await upload(asha.ctx, asha.residentId, "id_proof", true, "aadhaar.png");
    photo = await upload(asha.ctx, asha.residentId, "photo", true, "me.png");
    pending = await upload(asha.ctx, asha.residentId, "photo", false, "pending.png");
  });

  // AC8
  it("lists the agreement, ID proof and photo (not the pending upload) with download and status", async () => {
    const list = await listDocuments(asha.ctx, { residentId: asha.residentId }, deps);
    expect(list.map((d) => d.id).sort()).toEqual([agreement, idProof, photo].sort());
    expect(list.every((d) => d.canDownload && d.fileName !== null)).toBe(true);
    expect(list.find((d) => d.id === idProof)).toMatchObject({ review: { status: "pending" } });
    expect(list.find((d) => d.id === agreement)?.review).toBeNull();
    // Newest first.
    expect(list[0]!.id).toBe(photo);
  });

  // AC8
  it("shows verified and rejected-with-reason for the ID proof, and a replaced one after a re-upload", async () => {
    await setVerificationStatus(
      site.org.ownerCtx,
      { residentId: asha.residentId, status: "rejected", reason: "Blurry photo" },
      { database },
    );
    let list = await listDocuments(asha.ctx, { residentId: asha.residentId }, deps);
    expect(list.find((d) => d.id === idProof)?.review).toEqual({
      status: "rejected",
      reason: "Blurry photo",
    });
    const second = await upload(asha.ctx, asha.residentId, "id_proof", true, "aadhaar2.png");
    list = await listDocuments(asha.ctx, { residentId: asha.residentId }, deps);
    expect(list.find((d) => d.id === second)?.review).toEqual({ status: "pending", reason: null });
    expect(list.find((d) => d.id === idProof)?.review).toEqual({
      status: "replaced",
      reason: null,
    });
    await setVerificationStatus(
      site.org.ownerCtx,
      { residentId: asha.residentId, status: "verified" },
      { database },
    );
    list = await listDocuments(asha.ctx, { residentId: asha.residentId }, deps);
    expect(list.find((d) => d.id === second)?.review).toEqual({ status: "verified", reason: null });
  });

  // AC8
  it("downloads the own agreement through a 60 second attachment URL, without an audit row", async () => {
    const { url } = await authorizeDownload(asha.ctx, agreement, deps);
    const token = new URL(url, "http://x").searchParams.get("token")!;
    const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
      e: number;
    };
    expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
    expect(await storage.serveDownload(token)).toMatchObject({
      fileName: "agreement.pdf",
      contentType: "application/pdf",
    });
    expect(await viewedCount(site.org.orgId, agreement)).toBe(0);
  });

  // AC8
  it("downloads the own ID proof and writes one document.viewed row", async () => {
    const before = await viewedCount(site.org.orgId, idProof);
    const { url } = await authorizeDownload(asha.ctx, idProof, deps);
    expect(url).toContain("/api/dev-storage/download?token=");
    expect(await viewedCount(site.org.orgId, idProof)).toBe(before + 1);
  });

  // AC8
  it("answers one identical 404 for another resident's, another organisation's, a pending and an unknown document", async () => {
    const ravi = await newResidentAccount(site.org, site.p1, "Ravi Docs");
    const ravisAgreement = await upload(ravi.ctx, ravi.residentId, "agreement");
    const ravisId = await upload(ravi.ctx, ravi.residentId, "id_proof");
    const stranger = await newResidentAccount(other.org, other.p1, "Stranger");
    const strangers = await upload(stranger.ctx, stranger.residentId, "agreement");
    const unknown = "00000000-0000-4000-8000-000000000000";
    const errors: { code: string; message: string }[] = [];
    for (const id of [ravisAgreement, ravisId, strangers, pending, unknown, "not-a-uuid"]) {
      try {
        await authorizeDownload(asha.ctx, id, deps);
        throw new Error(`expected ${id} to be refused`);
      } catch (error) {
        errors.push(error as { code: string; message: string });
      }
    }
    expect(errors.map((e) => e.code)).toEqual(Array(6).fill("NOT_FOUND"));
    expect(new Set(errors.map((e) => e.message)).size).toBe(1);
    // Nobody saw Ravi's ID proof.
    expect(await viewedCount(site.org.orgId, ravisId)).toBe(0);
    // Ravi can't list Asha's documents either.
    expect(await codeOf(listDocuments(ravi.ctx, { residentId: asha.residentId }, deps))).toBe(
      "NOT_FOUND",
    );
  });

  // AC8
  it("keeps the staff rules: a warden still can't open an ID proof", async () => {
    const { newStaff } = await import("../support/inventory");
    const warden = await newStaff(site.org, "warden");
    expect(await codeOf(authorizeDownload(warden.ctx, idProof, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeDownload(warden.ctx, agreement, deps))).toBe("ok");
    expect(await codeOf(authorizeDownload(site.org.ownerCtx, idProof, deps))).toBe("ok");
  });
});

describe("documents by access phase (AC8, ADR-029)", () => {
  async function portalAt(userId: string, at: string): Promise<Ctx> {
    const result = await resolvePortalCtx(
      database,
      {
        sessionId: `s-${userId}`,
        userId,
        name: userId,
        email: `${userId}@maintenance.example`,
        emailVerified: true,
        twoFactorEnabled: false,
        activeMembershipId: null,
      },
      { clock: fakeClock(at) },
    );
    if (result.status !== "ok") throw new Error("no portal ctx");
    return result.ctx;
  }

  // AC8
  it("a former resident within the window downloads (302); an ended one gets 404", async () => {
    const gone = await newResidentAccount(site.org, site.p1, "Gone Docs");
    const agreement = await upload(gone.ctx, gone.residentId, "agreement");
    await placeStay(site.org, {
      propertyId: site.p1,
      bedId: site.bed1,
      residentId: gone.residentId,
      from: "2027-01-01",
      to: "2027-01-31",
    });
    await withTenant(
      site.org,
      (tx) =>
        tx.execute(sql`update residents set status = 'checked_out' where id = ${gone.residentId}`),
      database,
    );
    const former = await portalAt(gone.userId, "2027-02-10T10:00:00Z");
    expect(former.portalAccess).toBe("former");
    expect(await codeOf(authorizeDownload(former, agreement, deps))).toBe("ok");
    expect(
      (await listDocuments(former, { residentId: gone.residentId }, deps)).map((d) => d.id),
    ).toEqual([agreement]);

    const ended = await portalAt(gone.userId, "2028-02-10T10:00:00Z");
    expect(ended.portalAccess).toBe("ended");
    expect(await codeOf(authorizeDownload(ended, agreement, deps))).toBe("NOT_FOUND");
  });
});
