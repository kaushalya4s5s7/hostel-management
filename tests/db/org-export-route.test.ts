import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { resolveCtx } from "@/server/identity/ctx";
import { createLocalStorage } from "@/server/files/local";
import { createLogger } from "@/server/logger";
import { grantSupportAccess } from "@/server/support";
import { adminDatabaseUrl } from "../support/database";
import { ctxOf, database, newOrg, newStaff, pool, type Org } from "../support/inventory";
import { letters } from "../support/org-data";

/**
 * AC4: `GET /api/org-exports/:id?org=<slug>` against the real database, real context
 * resolution and the local storage backend. Only the session is a stand-in: the test names
 * the signed-in user, and `getCtx` resolves their membership as the app does.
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
vi.mock("@/server/export", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/export")>();
  return {
    ...actual,
    exportDownload: (ctx: Parameters<typeof actual.exportDownload>[0], id: string) =>
      actual.exportDownload(ctx, id, testDeps.value as never),
  };
});

// A real failure is logged by route(); the logger would read the environment.
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const { GET } = await import("../../src/app/api/org-exports/[exportId]/route");
const { requestOrgExport } = await import("@/server/export/service");

const admin = new Client({ connectionString: adminDatabaseUrl() });
const clock = fakeClock("2026-12-07T10:00:00Z");
let storage: ReturnType<typeof createLocalStorage>;
let a: Org;
let b: Org;
let readyId: string;
let foreignId: string;

const url = (id: string, query = "") => `http://localhost/api/org-exports/${id}${query}`;
const call = (id: string, query: string) =>
  GET(new Request(url(id, query)), { params: Promise.resolve({ exportId: id }) } as never);

beforeAll(async () => {
  await admin.connect();
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-export-route-")),
    secret: "test-only-secret-0123456789abcdef-export-route",
  });
  testDeps.value = {
    database,
    clock,
    storage,
    limits: {
      ORG_EXPORT_MAX_ROWS: 500_000,
      ORG_EXPORT_BUDGET_SECONDS: 40,
      ORG_EXPORT_MAX_PER_DAY: 50,
      ORG_EXPORT_KEEP_DAYS: 7,
    },
    logger: createLogger({ level: "silent" }),
  };
  a = await newOrg("routea");
  b = await newOrg("routeb");
  readyId = (await requestOrgExport(a.ownerCtx, testDeps.value as never)).exportId;
  foreignId = (await requestOrgExport(b.ownerCtx, testDeps.value as never)).exportId;
});
afterAll(async () => {
  await admin.end();
  await pool.end();
});
beforeEach(() => {
  state.userId = a.ownerId;
  clock.set("2026-12-07T10:00:00Z");
});

async function auditCount(orgId: string, action: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    `select count(*)::text as n from audit_log where org_id = $1 and action = $2`,
    [orgId, action],
  );
  return Number(rows[0]!.n);
}

describe("GET /api/org-exports/:id (AC4)", () => {
  // AC4
  it("redirects the owner (302) to a 60 second presigned link, audited", async () => {
    const before = await auditCount(a.orgId, "org_export.downloaded");
    const response = await call(readyId, `?org=${a.slug}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const location = new URL(response.headers.get("location")!, "http://localhost");
    const token = location.searchParams.get("token")!;
    // The local backend's token is the stand-in for the presigned URL: its claim carries the
    // 60 s expiry, the file name and the content type.
    const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
      e: number;
      f: string;
      t: string;
    };
    const left = claim.e - Date.now();
    expect(left).toBeGreaterThan(55_000);
    expect(left).toBeLessThanOrEqual(60_000);
    expect(claim.t).toBe("application/zip");
    expect(claim.f).toBe(`${a.slug}-export-2026-12-07.zip`);
    const served = await storage.serveDownload(token);
    expect(served).toMatchObject({ contentType: "application/zip", fileName: claim.f });
    expect(served!.bytes.length).toBeGreaterThan(100);
    expect(await auditCount(a.orgId, "org_export.downloaded")).toBe(before + 1);
  });

  const hidden = async (id: string, query: string) => {
    const before = await auditCount(a.orgId, "org_export.downloaded");
    const response = await call(id, query);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "NOT_FOUND", message: "We couldn't find that." },
    });
    expect(await auditCount(a.orgId, "org_export.downloaded")).toBe(before);
  };

  // AC4
  it("is the same 404 when signed out, or without the org parameter", async () => {
    state.userId = null;
    await hidden(readyId, `?org=${a.slug}`);
    state.userId = a.ownerId;
    await hidden(readyId, "");
    await hidden(readyId, "?org=");
    await hidden("not-a-uuid", `?org=${a.slug}`);
  });

  // AC4
  it("is the same 404 for an admin, and for any other member", async () => {
    for (const role of ["admin", "warden", "accountant", "maintenance"] as const) {
      const member = await newStaff(a, role);
      state.userId = member.userId;
      await hidden(readyId, `?org=${a.slug}`);
    }
  });

  // AC4
  it("is the same 404 for a support operator, even with a grant", async () => {
    const operatorId = `operator-${letters(8)}`;
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [operatorId, `${operatorId}@platform.example`],
    );
    await admin.query(
      `insert into platform_roles (user_id, role) values ($1, 'support_operator')`,
      [operatorId],
    );
    await grantSupportAccess(
      await ctxOf(a.ownerId, a.slug),
      { email: `${operatorId}@platform.example`, hours: 1, reason: "Check" },
      { database, limits: { SUPPORT_ACCESS_MAX_HOURS: 72 } },
    );
    state.userId = operatorId;
    expect((await resolveCtx(database, sessionOf(operatorId), a.slug)).status).toBe("ok");
    await hidden(readyId, `?org=${a.slug}`);
  });

  // AC4
  it("is the same 404 for another organisation's export id, with the own or the other slug", async () => {
    await hidden(foreignId, `?org=${a.slug}`);
    // Org A's owner is not a member of org B at all.
    await hidden(foreignId, `?org=${b.slug}`);
    state.userId = b.ownerId;
    await hidden(readyId, `?org=${b.slug}`);
    await hidden(readyId, `?org=${a.slug}`);
  });

  // AC4
  it("is the same 404 for an export that is running or failed", async () => {
    const make = async (status: string, reason: string | null) => {
      const { rows } = await admin.query<{ id: string }>(
        `insert into org_exports (org_id, requested_by, status, failure_reason, started_at)
         values ($1, $2, $3, $4, $5) returning id`,
        [a.orgId, a.ownerId, status, reason, new Date(clock.now().getTime() - 10_000)],
      );
      return rows[0]!.id;
    };
    const failed = await make("failed", "timeout");
    await hidden(failed, `?org=${a.slug}`);
    const running = await make("running", null);
    await hidden(running, `?org=${a.slug}`);
    await admin.query(`update org_exports set status = 'failed' where id = $1`, [running]);
  });

  // AC4
  it("is available until ORG_EXPORT_KEEP_DAYS after it was ready, exclusive, then 404", async () => {
    const { rows } = await admin.query<{ ready_at: Date }>(
      `select ready_at from org_exports where id = $1`,
      [readyId],
    );
    const readyAt = rows[0]!.ready_at.getTime();
    const keep = 7 * 86_400_000;
    clock.set(new Date(readyAt + keep - 1));
    expect((await call(readyId, `?org=${a.slug}`)).status).toBe(302);
    clock.set(new Date(readyAt + keep));
    await hidden(readyId, `?org=${a.slug}`);
    clock.set(new Date(readyAt + keep + 1));
    await hidden(readyId, `?org=${a.slug}`);
  });

  it("does not hide a real failure as a 404", async () => {
    testDeps.value = { ...(testDeps.value as object), storage: null };
    try {
      const response = await call(readyId, `?org=${a.slug}`);
      expect(response.status).toBe(500);
    } finally {
      testDeps.value = { ...(testDeps.value as object), storage };
    }
  });

  it("never says why: the body is the same for a refused caller and a missing export", async () => {
    state.userId = null;
    const response = await call(readyId, `?org=${a.slug}`);
    expect(JSON.stringify(await response.json())).not.toMatch(/sign in|forbidden|owner/i);
  });
});

function sessionOf(userId: string) {
  return {
    sessionId: `s-${userId}`,
    userId,
    name: userId,
    email: `${userId}@session.example`,
    emailVerified: true,
    twoFactorEnabled: true,
    activeMembershipId: null,
  };
}
