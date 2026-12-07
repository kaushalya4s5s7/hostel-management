import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import {
  authorizeTicketPhotoDownload,
  confirmTicketPhotoUpload,
  requestTicketPhotoUpload,
} from "@/server/maintenance/photos";
import { getTicket } from "@/server/maintenance/tickets";
import { assignTicket, closeTicket, reopenTicket } from "@/server/maintenance/workflow";
import { authorizeDownload } from "@/server/residents/documents";
import { codeOf, database, newStaff, pool, setSubscription } from "../support/inventory";
import {
  auditCount,
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * Ticket photos against the real database and the local storage backend (maintenance-03):
 * AC10 (types, size, limit, magic number, closed ticket, idempotent confirm, who may add, the
 * authorised download as each role and another organisation, and /api/documents refusing a
 * ticket photo). The route's own wiring is tested in `route.test.ts` next to it.
 */
afterAll(() => pool.end());

const secret = "test-only-secret-0123456789abcdef-ticket-photos";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const HTML = new TextEncoder().encode("<html><body>not a png</body></html>");

let storage: ReturnType<typeof createLocalStorage>;
let deps: typeof maintenanceDeps & { storage: typeof storage };
let site: Site;
let warden: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;

beforeAll(async () => {
  storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-photos-")), secret });
  deps = { ...maintenanceDeps, storage };
  site = await newSite("photos");
  warden = await newStaff(site.org, "warden", [site.p1]);
  plumber = await newStaff(site.org, "maintenance", [site.p1]);
  resident = await newResidentAccount(site.org, site.p1, "Photo Resident");
});

type Ctx = Parameters<typeof requestTicketPhotoUpload>[0];

async function ticket(opts: { assignTo?: string; linked?: boolean } = {}) {
  const { ticketId } = await raise(
    site.org.ownerCtx,
    { propertyId: site.p1, ...(opts.linked ? { residentId: resident.residentId } : {}) },
    deps,
  );
  if (opts.assignTo) {
    await assignTicket(
      warden.ctx,
      { ticketId, assigneeMembershipId: opts.assignTo, fromStatus: "open" },
      deps,
    );
  }
  return ticketId;
}

/** The browser's part: request, send the bytes to storage, return the document id. */
async function stored(
  ctx: Ctx,
  ticketId: string,
  bytes: Uint8Array,
  contentType: string,
  fileName = "photo.png",
) {
  const upload = await requestTicketPhotoUpload(
    ctx,
    { ticketId, fileName, contentType, sizeBytes: bytes.length },
    deps,
  );
  await storage.acceptUpload(upload.upload.fields.token!, contentType, bytes);
  return upload.documentId;
}

async function photo(ctx: Ctx, ticketId: string, bytes = PNG, contentType = "image/png") {
  const documentId = await stored(ctx, ticketId, bytes, contentType);
  await confirmTicketPhotoUpload(ctx, { documentId }, deps);
  return documentId;
}

const photos = async (ticketId: string) =>
  (await getTicket(site.org.ownerCtx, { ticketId }, deps)).photos;

describe("uploads (AC10)", () => {
  // AC10
  it("accepts a JPEG, a PNG and a WebP, up to the limit, then TOO_MANY_PHOTOS", async () => {
    const ticketId = await ticket();
    await photo(warden.ctx, ticketId, JPEG, "image/jpeg");
    await photo(warden.ctx, ticketId, PNG, "image/png");
    await photo(warden.ctx, ticketId, WEBP, "image/webp");
    expect(await photos(ticketId)).toHaveLength(3);
    expect(
      await codeOf(
        requestTicketPhotoUpload(
          warden.ctx,
          { ticketId, fileName: "4.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("TOO_MANY_PHOTOS");
    expect(await photos(ticketId)).toHaveLength(3);
  });

  // AC10
  it("refuses a PDF (FILE_TYPE_NOT_ALLOWED) and an oversize file (FILE_TOO_LARGE) before storing anything", async () => {
    const ticketId = await ticket();
    const base = { ticketId, fileName: "a.pdf", sizeBytes: 10 };
    expect(
      await codeOf(
        requestTicketPhotoUpload(warden.ctx, { ...base, contentType: "application/pdf" }, deps),
      ),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(
      await codeOf(
        requestTicketPhotoUpload(warden.ctx, { ...base, contentType: "text/html" }, deps),
      ),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(
      await codeOf(
        requestTicketPhotoUpload(
          warden.ctx,
          { ...base, contentType: "image/png", sizeBytes: 1001 },
          deps,
        ),
      ),
    ).toBe("FILE_TOO_LARGE");
    expect(await photos(ticketId)).toEqual([]);
  });

  // AC10
  it("refuses a .png whose bytes are HTML (UPLOAD_MISMATCH) and a missing object (UPLOAD_MISSING)", async () => {
    const ticketId = await ticket();
    const fake = await stored(warden.ctx, ticketId, HTML, "image/png");
    expect(await codeOf(confirmTicketPhotoUpload(warden.ctx, { documentId: fake }, deps))).toBe(
      "UPLOAD_MISMATCH",
    );
    const missing = (
      await requestTicketPhotoUpload(
        warden.ctx,
        { ticketId, fileName: "x.png", contentType: "image/png", sizeBytes: 10 },
        deps,
      )
    ).documentId;
    expect(await codeOf(confirmTicketPhotoUpload(warden.ctx, { documentId: missing }, deps))).toBe(
      "UPLOAD_MISSING",
    );
    expect(await photos(ticketId)).toEqual([]);
  });

  // AC10
  it("refuses a photo on a closed ticket (INVALID_TRANSITION), and accepts one again once reopened", async () => {
    const ticketId = await ticket();
    const pending = await stored(warden.ctx, ticketId, PNG, "image/png");
    await closeTicket(warden.ctx, { ticketId, fromStatus: "open", reason: "withdrawn" }, deps);
    expect(
      await codeOf(
        requestTicketPhotoUpload(
          warden.ctx,
          { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    // An upload requested before the close can't be confirmed after it either.
    expect(await codeOf(confirmTicketPhotoUpload(warden.ctx, { documentId: pending }, deps))).toBe(
      "INVALID_TRANSITION",
    );
    await reopenTicket(warden.ctx, { ticketId, fromStatus: "closed", reason: "Again" }, deps);
    expect(await codeOf(confirmTicketPhotoUpload(warden.ctx, { documentId: pending }, deps))).toBe(
      "ok",
    );
  });

  // AC10
  it("confirming twice gives one photo and one audit row, and the audit row has no file name", async () => {
    const ticketId = await ticket();
    const documentId = await stored(warden.ctx, ticketId, PNG, "image/png", "my-secret-name.png");
    const first = await confirmTicketPhotoUpload(warden.ctx, { documentId }, deps);
    const second = await confirmTicketPhotoUpload(warden.ctx, { documentId }, deps);
    expect(first).toEqual({ documentId, status: "uploaded" });
    expect(second).toEqual(first);
    expect(await photos(ticketId)).toHaveLength(1);
    expect(await auditCount(site.org.orgId, "ticket.photo_added", ticketId)).toBe(1);
    const { rows } = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ after: unknown }>(
          sql`select after from audit_log where entity_id = ${ticketId} and action = 'ticket.photo_added'`,
        ),
      database,
    );
    expect(JSON.stringify(rows[0]!.after)).not.toContain("my-secret-name");
  });

  // AC10
  it("does not count a pending upload, and two concurrent confirms at the limit let one in", async () => {
    const ticketId = await ticket();
    await photo(warden.ctx, ticketId);
    await photo(warden.ctx, ticketId);
    const a = await stored(warden.ctx, ticketId, PNG, "image/png");
    const b = await stored(warden.ctx, ticketId, PNG, "image/png");
    expect(await photos(ticketId)).toHaveLength(2);
    const results = await Promise.allSettled([
      confirmTicketPhotoUpload(warden.ctx, { documentId: a }, deps),
      confirmTicketPhotoUpload(warden.ctx, { documentId: b }, deps),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((failed.reason as { code: string }).code).toBe("TOO_MANY_PHOTOS");
    expect(await photos(ticketId)).toHaveLength(3);
  });

  // AC10
  it("lets the linked resident, the assignee and a triage role add one, and nobody else", async () => {
    const ticketId = await ticket({ assignTo: plumber.membershipId, linked: true });
    await photo(resident.ctx, ticketId);
    await photo(plumber.ctx, ticketId);
    await photo(warden.ctx, ticketId);

    const stranger = await newResidentAccount(site.org, site.p1, "Stranger");
    const otherPlumber = await newStaff(site.org, "maintenance", [site.p1]);
    const accountant = await newStaff(site.org, "accountant", "all");
    const request = (ctx: Ctx) =>
      requestTicketPhotoUpload(
        ctx,
        { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
        { ...deps, limits: { ...deps.limits, TICKET_MAX_PHOTOS: 10 } },
      );
    expect(await codeOf(request(stranger.ctx))).toBe("NOT_FOUND");
    expect(await codeOf(request(otherPlumber.ctx))).toBe("NOT_FOUND");
    expect(await codeOf(request(accountant.ctx))).toBe("FORBIDDEN");
  });

  // AC10
  it("is refused in a read-only organisation (ORG_READ_ONLY)", async () => {
    const lapsed = await newSite("photosro");
    const w = await newStaff(lapsed.org, "warden", "all");
    const { ticketId } = await raise(w.ctx, { propertyId: lapsed.p1 }, deps);
    await setSubscription(lapsed.org, { status: "read_only" });
    const roWarden = await newStaff(lapsed.org, "warden", "all");
    expect(
      await codeOf(
        requestTicketPhotoUpload(
          roWarden.ctx,
          { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("ORG_READ_ONLY");
  });
});

describe("the download (AC10)", () => {
  let ticketId: string;
  let documentId: string;
  beforeAll(async () => {
    ticketId = await ticket({ assignTo: plumber.membershipId, linked: true });
    documentId = await photo(warden.ctx, ticketId);
  });

  // AC10
  it("gives an authorised viewer a 60 second attachment URL", async () => {
    const { url } = await authorizeTicketPhotoDownload(warden.ctx, documentId, deps);
    expect(url).toContain("/api/dev-storage/download?token=");
    const token = new URL(url, "http://x").searchParams.get("token")!;
    const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
      e: number;
    };
    expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
    expect(claim.e - Date.now()).toBeGreaterThan(50_000);
    expect(await storage.serveDownload(token)).toMatchObject({ contentType: "image/png" });
  });

  // AC10
  it("serves the owner, the in-scope warden, the assignee and the linked resident", async () => {
    for (const ctx of [site.org.ownerCtx, warden.ctx, plumber.ctx, resident.ctx]) {
      expect(await codeOf(authorizeTicketPhotoDownload(ctx, documentId, deps))).toBe("ok");
    }
  });

  // AC10
  it("is NOT_FOUND for another resident, an unassigned maintenance member, an accountant, a warden out of scope and another organisation", async () => {
    const stranger = await newResidentAccount(site.org, site.p1, "Other Resident");
    const idle = await newStaff(site.org, "maintenance", [site.p1]);
    const accountant = await newStaff(site.org, "accountant", "all");
    const p2Warden = await newStaff(site.org, "warden", [site.p2]);
    const other = await newSite("photosx");
    for (const ctx of [stranger.ctx, idle.ctx, accountant.ctx, p2Warden.ctx, other.org.ownerCtx]) {
      expect(await codeOf(authorizeTicketPhotoDownload(ctx, documentId, deps))).toBe("NOT_FOUND");
    }
    expect(
      await codeOf(
        authorizeTicketPhotoDownload(
          { ...warden.ctx, support: { until: new Date(Date.now() + 1000) } },
          documentId,
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  // AC10
  it("is NOT_FOUND for a pending upload and for an id that isn't a photo", async () => {
    const pending = await stored(warden.ctx, ticketId, PNG, "image/png");
    expect(await codeOf(authorizeTicketPhotoDownload(warden.ctx, pending, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeTicketPhotoDownload(warden.ctx, ticketId, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(authorizeTicketPhotoDownload(warden.ctx, "nope", deps))).toBe("NOT_FOUND");
  });

  // AC10
  it("is not served by /api/documents/:id, which stays 404 for a ticket photo", async () => {
    expect(await codeOf(authorizeDownload(site.org.ownerCtx, documentId, deps))).toBe("NOT_FOUND");
    expect(await codeOf(authorizeDownload(warden.ctx, documentId, deps))).toBe("NOT_FOUND");
  });

  // AC10
  it("keeps a photo visible on a closed ticket's detail (photos are never deleted)", async () => {
    const t = await ticket();
    await photo(warden.ctx, t);
    await closeTicket(warden.ctx, { ticketId: t, fromStatus: "open", reason: "duplicate" }, deps);
    expect((await photos(t)).length).toBe(1);
  });
});
