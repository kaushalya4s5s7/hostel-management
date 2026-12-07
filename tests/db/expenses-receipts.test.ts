import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  authorizeExpenseReceiptDownload,
  confirmExpenseReceiptUpload,
  recordExpense,
  requestExpenseReceiptUpload,
  voidExpense,
} from "@/server/expenses";
import { createLocalStorage } from "@/server/files/local";
import { authorizeDownload } from "@/server/residents/documents";
import { authorizeTicketPhotoDownload } from "@/server/maintenance/photos";
import { auditRows } from "../support/allocation";
import { codeOf, database, newStaff, pool, type Org } from "../support/inventory";
import { newProperty, reportClock, reportOrg } from "../support/reports";

/**
 * Expense receipts against the real database and the local storage backend
 * (dashboard-and-reports-03): AC11: types, size, magic number, one receipt, void expenses, the
 * idempotent confirm, the download route's 302 and every 404, and the other two document routes
 * refusing a receipt.
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));
const testDeps = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/server/identity", async () => {
  const { AppError } = await import("@/server/errors");
  const { resolveCtx } = await import("@/server/identity/ctx");
  const { database } = await import("../support/inventory");
  return {
    getCtx: async (slug: string) => {
      const userId = state.userId;
      const result = await resolveCtx(
        database,
        userId
          ? {
              sessionId: `s-${userId}`,
              userId,
              name: userId,
              email: `${userId}@session.example`,
              emailVerified: true,
              twoFactorEnabled: true,
              activeMembershipId: null,
            }
          : null,
        slug,
      );
      if (result.status === "ok") return result.ctx;
      if (result.status === "unauthenticated") {
        throw new AppError("UNAUTHENTICATED", "Please sign in to continue.");
      }
      throw new AppError("NOT_FOUND", "We couldn't find that.");
    },
  };
});
vi.mock("@/server/expenses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/expenses")>();
  return {
    ...actual,
    authorizeExpenseReceiptDownload: (
      ctx: Parameters<typeof actual.authorizeExpenseReceiptDownload>[0],
      id: string,
    ) => actual.authorizeExpenseReceiptDownload(ctx, id, testDeps.value as never),
  };
});
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const { GET } = await import("../../src/app/api/expense-receipts/[documentId]/route");

afterAll(() => pool.end());

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const PDF = new TextEncoder().encode("%PDF-1.7\n%test\n");
const GIF = new TextEncoder().encode("GIF89a......");

let storage: ReturnType<typeof createLocalStorage>;
let deps: {
  database: typeof database;
  clock: ReturnType<typeof reportClock>;
  storage: typeof storage;
  limits: { MAX_UPLOAD_BYTES: number; PAGE_SIZE: number; MAX_PAGE_SIZE: number };
};
let org: Org;
let other: Org;
let p1: Awaited<ReturnType<typeof newProperty>>;
let p2: Awaited<ReturnType<typeof newProperty>>;
let accountant: Awaited<ReturnType<typeof newStaff>>;

beforeAll(async () => {
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-receipts-")),
    secret: "test-only-secret-0123456789abcdef-receipts",
  });
  deps = {
    database,
    clock: reportClock(),
    storage,
    limits: { MAX_UPLOAD_BYTES: 1000, PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 },
  };
  testDeps.value = deps;
  org = await reportOrg("rcpt");
  other = await reportOrg("rcpt-other");
  p1 = await newProperty(org, "RC-1", 2);
  p2 = await newProperty(org, "RC-2", 2);
  accountant = await newStaff(org, "accountant", [p1.propertyId]);
});

async function expense(propertyId = p1.propertyId, ctx = org.ownerCtx) {
  return (
    await recordExpense(
      ctx,
      {
        propertyId,
        category: "repairs",
        vendor: "Fix It Ltd",
        amountPaise: 50_000,
        spentOn: "2027-01-05",
        mode: "cash",
        idempotencyKey: randomUUID(),
      },
      deps,
    )
  ).expenseId;
}

type Ctx = Parameters<typeof requestExpenseReceiptUpload>[0];

/** The browser's part: request, send the bytes to storage, return the document id. */
async function stored(ctx: Ctx, expenseId: string, bytes: Uint8Array, contentType: string) {
  const upload = await requestExpenseReceiptUpload(
    ctx,
    { expenseId, fileName: "receipt.bin", contentType, sizeBytes: bytes.length },
    deps,
  );
  await storage.acceptUpload(upload.upload.fields.token!, contentType, bytes);
  return upload.documentId;
}

async function attach(
  expenseId: string,
  bytes = PNG,
  contentType = "image/png",
  ctx: Ctx = org.ownerCtx,
) {
  const documentId = await stored(ctx, expenseId, bytes, contentType);
  await confirmExpenseReceiptUpload(ctx, { documentId }, deps);
  return documentId;
}

async function receiptOf(expenseId: string): Promise<string | null> {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ r: string | null }>(
          sql`select receipt_document_id as r from expenses where id = ${expenseId}`,
        )
      ).rows[0]!.r,
    database,
  );
}

describe("uploads (AC11)", () => {
  // AC11
  it.each([
    ["image/jpeg", JPEG],
    ["image/png", PNG],
    ["image/webp", WEBP],
    ["application/pdf", PDF],
  ] as const)("attaches a %s receipt and audits it once", async (contentType, bytes) => {
    const expenseId = await expense();
    const documentId = await attach(expenseId, bytes, contentType, accountant.ctx);
    expect(await receiptOf(expenseId)).toBe(documentId);
    const audit = await auditRows(org, "expense.receipt_attached", expenseId);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toEqual({ documentId, contentType, sizeBytes: bytes.length });
    expect(JSON.stringify(audit[0]!.after)).not.toContain("receipt.bin");
  });

  // AC11
  it("returns the same result when the upload is confirmed twice, with no new audit row", async () => {
    const expenseId = await expense();
    const documentId = await stored(org.ownerCtx, expenseId, PNG, "image/png");
    const first = await confirmExpenseReceiptUpload(org.ownerCtx, { documentId }, deps);
    const second = await confirmExpenseReceiptUpload(org.ownerCtx, { documentId }, deps);
    expect(second).toEqual(first);
    expect(first).toMatchObject({ documentId, expenseId, status: "uploaded" });
    expect(await auditRows(org, "expense.receipt_attached", expenseId)).toHaveLength(1);
  });

  // AC11
  it("refuses a GIF, a file over the limit, a PNG declared as PDF and a missing object", async () => {
    const expenseId = await expense();
    const request = (extra: Record<string, unknown>) =>
      requestExpenseReceiptUpload(
        org.ownerCtx,
        { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: 10, ...extra },
        deps,
      );
    expect(await codeOf(request({ contentType: "image/gif" }))).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(await codeOf(request({ sizeBytes: 1001 }))).toBe("FILE_TOO_LARGE");
    // A PNG declared as PDF: the first bytes give it away.
    const mismatched = await stored(org.ownerCtx, expenseId, PNG, "application/pdf");
    expect(
      await codeOf(confirmExpenseReceiptUpload(org.ownerCtx, { documentId: mismatched }, deps)),
    ).toBe("UPLOAD_MISMATCH");
    const gif = await stored(org.ownerCtx, expenseId, GIF, "image/png");
    expect(await codeOf(confirmExpenseReceiptUpload(org.ownerCtx, { documentId: gif }, deps))).toBe(
      "UPLOAD_MISMATCH",
    );
    // Requested but never uploaded.
    const missing = await requestExpenseReceiptUpload(
      org.ownerCtx,
      { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: 10 },
      deps,
    );
    expect(
      await codeOf(
        confirmExpenseReceiptUpload(org.ownerCtx, { documentId: missing.documentId }, deps),
      ),
    ).toBe("UPLOAD_MISSING");
    expect(await receiptOf(expenseId)).toBeNull();
    expect(await auditRows(org, "expense.receipt_attached", expenseId)).toHaveLength(0);
  });

  // AC11
  it("refuses a second receipt and a receipt for a void expense", async () => {
    const expenseId = await expense();
    await attach(expenseId);
    expect(
      await codeOf(
        requestExpenseReceiptUpload(
          org.ownerCtx,
          { expenseId, fileName: "again.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("INVALID_TRANSITION");

    const voided = await expense();
    await voidExpense(org.ownerCtx, { expenseId: voided, reason: "wrong" }, deps);
    expect(
      await codeOf(
        requestExpenseReceiptUpload(
          org.ownerCtx,
          { expenseId: voided, fileName: "v.png", contentType: "image/png", sizeBytes: 10 },
          deps,
        ),
      ),
    ).toBe("INVALID_TRANSITION");

    // Two uploads requested before either is confirmed: the second confirm is refused.
    const raced = await expense();
    const first = await stored(org.ownerCtx, raced, PNG, "image/png");
    const second = await stored(org.ownerCtx, raced, JPEG, "image/jpeg");
    await confirmExpenseReceiptUpload(org.ownerCtx, { documentId: first }, deps);
    expect(
      await codeOf(confirmExpenseReceiptUpload(org.ownerCtx, { documentId: second }, deps)),
    ).toBe("INVALID_TRANSITION");
    expect(await receiptOf(raced)).toBe(first);

    // And the database holds the line: the receipt is set once.
    await expect(
      withTenant(
        org,
        (tx) =>
          tx.execute(sql`update expenses set receipt_document_id = ${second} where id = ${raced}`),
        database,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  // AC11
  it("is for expense.manage in scope: NOT_FOUND for another organisation or property, FORBIDDEN for a warden", async () => {
    const outside = await expense(p2.propertyId);
    const own = await expense();
    const request = (ctx: Ctx, expenseId: string) =>
      requestExpenseReceiptUpload(
        ctx,
        { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: 10 },
        deps,
      );
    expect(await codeOf(request(accountant.ctx, outside))).toBe("NOT_FOUND");
    expect(await codeOf(request(other.ownerCtx, own))).toBe("NOT_FOUND");
    const warden = await newStaff(org, "warden");
    expect(await codeOf(request(warden.ctx, own))).toBe("FORBIDDEN");
    const documentId = await stored(org.ownerCtx, own, PNG, "image/png");
    expect(await codeOf(confirmExpenseReceiptUpload(other.ownerCtx, { documentId }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(confirmExpenseReceiptUpload(accountant.ctx, { documentId }, deps))).toBe(
      "ok",
    );
  });
});

describe("downloads (AC11)", () => {
  let expenseId: string;
  let documentId: string;

  beforeAll(async () => {
    expenseId = await expense();
    documentId = await attach(expenseId, PNG, "image/png");
  });

  const call = (id: string, query: string) =>
    GET(new Request(`http://localhost/api/expense-receipts/${id}${query}`), {
      params: Promise.resolve({ documentId: id }),
    } as never);

  // AC11
  it("redirects the owner and an accountant in scope (302) to a 60 second attachment", async () => {
    for (const userId of [org.ownerId, accountant.userId]) {
      state.userId = userId;
      const response = await call(documentId, `?org=${org.slug}`);
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const token = new URL(response.headers.get("location")!, "http://localhost").searchParams.get(
        "token",
      )!;
      const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
        e: number;
        t: string;
      };
      expect(claim.e - Date.now()).toBeGreaterThan(55_000);
      expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
      expect(claim.t).toBe("image/png");
      expect((await storage.serveDownload(token))!.bytes.length).toBe(PNG.length);
    }
  });

  // AC11
  it("is the same 404 for signed out, no org, another organisation, a lost scope, a role without report.finance, a pending upload and an unknown id", async () => {
    const warden = await newStaff(org, "warden");
    const scoped = await newStaff(org, "accountant", [p2.propertyId]);
    const pending = await stored(org.ownerCtx, await expense(), PNG, "image/png");
    const cases: [string, string | null, string, string][] = [
      ["signed out", null, documentId, `?org=${org.slug}`],
      ["no org", org.ownerId, documentId, ""],
      ["another organisation", other.ownerId, documentId, `?org=${org.slug}`],
      ["wrong slug", org.ownerId, documentId, `?org=${other.slug}`],
      ["outside the scope", scoped.userId, documentId, `?org=${org.slug}`],
      ["a warden", warden.userId, documentId, `?org=${org.slug}`],
      ["a pending upload", org.ownerId, pending, `?org=${org.slug}`],
      ["an unknown id", org.ownerId, randomUUID(), `?org=${org.slug}`],
      ["a malformed id", org.ownerId, "not-an-id", `?org=${org.slug}`],
    ];
    const bodies = new Set<string>();
    for (const [label, userId, id, query] of cases) {
      state.userId = userId;
      const response = await call(id, query);
      expect([label, response.status]).toEqual([label, 404]);
      bodies.add(await response.text());
    }
    expect(bodies.size).toBe(1);
  });

  // AC11
  it("is not served by /api/documents or /api/ticket-photos, which answer NOT_FOUND for a receipt", async () => {
    await expect(
      authorizeDownload(org.ownerCtx, documentId, { database, storage } as never),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      authorizeTicketPhotoDownload(org.ownerCtx, documentId, { database, storage } as never),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // AC11
  it("serves a receipt through its own service only for report.finance", async () => {
    const warden = await newStaff(org, "warden");
    expect(await codeOf(authorizeExpenseReceiptDownload(warden.ctx, documentId, deps))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(authorizeExpenseReceiptDownload(org.ownerCtx, documentId, deps))).toBe(
      "ok",
    );
  });
});
