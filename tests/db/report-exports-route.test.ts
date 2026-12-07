import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import { requestExport } from "@/server/reports";
import { auditRows } from "../support/allocation";
import { database, newStaff, pool, type Org } from "../support/inventory";
import { newProperty, placeStay, reportClock, reportOrg } from "../support/reports";

/**
 * `GET /api/exports/:exportId?org=` against the real database and the local storage backend
 * (dashboard-and-reports-04, AC15): the 302 with one audit row per download, the 202 while the
 * job is not done, and one 404 for everything else. Only the session is a stand-in.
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
vi.mock("@/server/reports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/reports")>();
  return {
    ...actual,
    authorizeExportDownload: (
      ctx: Parameters<typeof actual.authorizeExportDownload>[0],
      id: string,
    ) => actual.authorizeExportDownload(ctx, id, testDeps.value as never),
  };
});
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const { GET } = await import("../../src/app/api/exports/[exportId]/route");

afterAll(() => pool.end());

const clock = reportClock();
const limits = {
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  DASHBOARD_WINDOW_DAYS: 7,
  JOB_MAX_ATTEMPTS: 5,
  JOB_BATCH_SECONDS: 40,
  JOB_KICK_SECONDS: 10,
  EXPORT_MAX_ROWS: 1000,
  EXPORT_PDF_MAX_ROWS: 100,
  EXPORT_KEEP_DAYS: 7,
};
let storage: ReturnType<typeof createLocalStorage>;
let org: Org;
let other: Org;
let p1: Awaited<ReturnType<typeof newProperty>>;
let warden: Awaited<ReturnType<typeof newStaff>>;
let readyId: string;
let pendingId: string;

const call = (id: string, query: string) =>
  GET(new Request(`http://localhost/api/exports/${id}${query}`), {
    params: Promise.resolve({ exportId: id }),
  } as never);

/** An export made by `ctx`: with the job run (`ready`), or only queued. */
async function made(ctx: Parameters<typeof requestExport>[0], run: boolean, report = "occupancy") {
  const services = { storage, exportLimits: limits } as never;
  const requested = await requestExport(
    ctx,
    { report: report as "occupancy", format: "csv", filters: {}, idempotencyKey: randomUUID() },
    {
      database,
      clock,
      limits,
      // A kick that finds nothing to run leaves the job queued.
      services: run ? services : ({ ...(services as object), storage: undefined } as never),
    },
  );
  return requested.exportId;
}

async function setRow(orgOf: Org, id: string, set: ReturnType<typeof sql>) {
  await withTenant(
    orgOf,
    (tx) => tx.execute(sql`update report_exports set ${set} where id = ${id}`),
    database,
  );
}

beforeAll(async () => {
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-export-route-")),
    secret: "test-only-secret-0123456789abcdef-report-route",
  });
  testDeps.value = { database, clock, storage, limits };
  org = await reportOrg("rroute");
  other = await reportOrg("rroute-other");
  p1 = await newProperty(org, "RR-1", 2);
  await placeStay(org, { propertyId: p1.propertyId, bedId: p1.bedIds[0]!, from: "2026-12-01" });
  warden = await newStaff(org, "warden", [p1.propertyId]);
  readyId = await made(org.ownerCtx, true);
  // Queued: insert the row and its job without running anything.
  pendingId = await withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ id: string }>(sql`
          insert into report_exports (org_id, requested_by, report, format, filters, as_of, idempotency_key)
          values (${org.orgId}, ${org.ownerId}, 'occupancy', 'csv',
                  ${JSON.stringify({ scope: "all" })}::jsonb, now(), ${randomUUID()})
          returning id`)
      ).rows[0]!.id,
    database,
  );
});
beforeEach(() => {
  state.userId = org.ownerId;
  clock.set("2027-01-10T04:00:00Z");
});

describe("GET /api/exports/:id (AC15)", () => {
  // AC15
  it("redirects the requester (302) to a 60 second attachment and audits each download", async () => {
    const before = (await auditRows(org, "report_export.downloaded", readyId)).length;
    for (let n = 1; n <= 2; n += 1) {
      const response = await call(readyId, `?org=${org.slug}`);
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const token = new URL(response.headers.get("location")!, "http://localhost").searchParams.get(
        "token",
      )!;
      const claim = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()) as {
        e: number;
        f: string;
        t: string;
      };
      expect(claim.e - Date.now()).toBeGreaterThan(55_000);
      expect(claim.e - Date.now()).toBeLessThanOrEqual(60_000);
      expect(claim.f).toBe("occupancy-2027-01-10.csv");
      expect(claim.t).toContain("text/csv");
      expect((await storage.serveDownload(token))!.bytes.length).toBeGreaterThan(10);
      expect((await auditRows(org, "report_export.downloaded", readyId)).length).toBe(before + n);
    }
  });

  // AC15
  it("answers 202 pending while the export is queued or running", async () => {
    const response = await call(pendingId, `?org=${org.slug}`);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "pending" });
    await setRow(org, pendingId, sql`status = 'running'`);
    expect((await call(pendingId, `?org=${org.slug}`)).status).toBe(202);
    expect((await auditRows(org, "report_export.downloaded", pendingId)).length).toBe(0);
  });

  // AC15
  it("is the same 404 for every other case", async () => {
    const otherOrgExport = await made(other.ownerCtx, true);
    const wardenExport = await made(warden.ctx, true);
    const failed = await made(org.ownerCtx, true);
    await setRow(
      org,
      failed,
      sql`status = 'failed', failure_reason = 'internal', storage_key = null`,
    );
    const expired = await made(org.ownerCtx, true);
    await setRow(org, expired, sql`ready_at = '2027-01-01T00:00:00Z'`);
    const lostScope = await made(warden.ctx, true);
    const scoped = await newStaff(org, "warden", [p1.propertyId]);
    const lostRole = await made(scoped.ctx, true);
    await withTenant(
      org,
      (tx) =>
        tx.execute(
          sql`update memberships set role = 'maintenance' where id = ${scoped.membershipId}`,
        ),
      database,
    );
    // The warden's file covered only P1; widen the stored scope to P1 plus a stranger's property.
    await setRow(
      org,
      lostScope,
      sql`filters = ${JSON.stringify({ scope: [p1.propertyId, randomUUID()] })}::jsonb`,
    );

    const cases: [string, string | null, string, string][] = [
      ["signed out", null, readyId, `?org=${org.slug}`],
      ["no org", org.ownerId, readyId, ""],
      ["another organisation", other.ownerId, readyId, `?org=${org.slug}`],
      ["a foreign id from another organisation", org.ownerId, otherOrgExport, `?org=${org.slug}`],
      ["another member", org.ownerId, wardenExport, `?org=${org.slug}`],
      ["lost permission", scoped.userId, lostRole, `?org=${org.slug}`],
      ["lost scope", warden.userId, lostScope, `?org=${org.slug}`],
      ["failed", org.ownerId, failed, `?org=${org.slug}`],
      ["expired", org.ownerId, expired, `?org=${org.slug}`],
      ["unknown", org.ownerId, randomUUID(), `?org=${org.slug}`],
      ["malformed", org.ownerId, "nope", `?org=${org.slug}`],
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

  // AC15
  it("downloads within the keep days and stops after them (fake clock)", async () => {
    const id = await made(org.ownerCtx, true);
    const [first] = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ ready_at: string }>(
            sql`select ready_at::text from report_exports where id = ${id}`,
          )
        ).rows,
      database,
    );
    const readyAt = new Date(first!.ready_at).getTime();
    clock.set(new Date(readyAt + 7 * 86_400_000 - 1000));
    expect((await call(id, `?org=${org.slug}`)).status).toBe(302);
    clock.set(new Date(readyAt + 7 * 86_400_000 + 1000));
    expect((await call(id, `?org=${org.slug}`)).status).toBe(404);
  });
});

describe("a storage failure while presigning (AC15)", () => {
  it("writes no report_export.downloaded audit row", async () => {
    const id = await made(org.ownerCtx, true);
    const before = (await auditRows(org, "report_export.downloaded", id)).length;
    const original = testDeps.value;
    testDeps.value = {
      ...(original as object),
      storage: {
        ...storage,
        presignDownload: async () => {
          throw new Error("storage down");
        },
      },
    };
    try {
      const response = await call(id, `?org=${org.slug}`);
      expect(response.status).toBe(500);
    } finally {
      testDeps.value = original;
    }
    expect((await auditRows(org, "report_export.downloaded", id)).length).toBe(before);
    // With storage back, the download works and is audited once.
    expect((await call(id, `?org=${org.slug}`)).status).toBe(302);
    expect((await auditRows(org, "report_export.downloaded", id)).length).toBe(before + 1);
  });
});
