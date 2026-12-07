import ExcelJS from "exceljs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exampleRow, fieldsOf, IMPORT_KINDS, isExampleRow } from "@/lib/imports/fields";
import { readCsv } from "@/server/imports/sheet";
import { readXlsx } from "@/server/imports/xlsx";
import { newBigOrg, newProperty } from "../support/allocation";
import {
  CSV_TYPE,
  batchRow,
  csv,
  importDeps,
  rowsOf,
  upload,
  validatedBatch,
  work,
  XLSX_TYPE,
  type Deps,
} from "../support/imports";
import { adminDatabaseUrl } from "../support/database";
import { newOrg, newStaff, next, pool, type Org } from "../support/inventory";

/**
 * The template and report routes (bulk-import-02): AC1 (templates per kind and format, the
 * example row, the Notes sheet, 404 for every refusal) and the report route's refusals (AC6, AC11).
 * Only the session is a stand-in: the test names the signed-in user and `getCtx` resolves the
 * membership as the app does.
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));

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
vi.mock("@/server/imports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/imports")>();
  const { database } = await import("../support/inventory");
  return {
    ...actual,
    importReport: (ctx: Parameters<typeof actual.importReport>[0], input: { batchId: string }) =>
      actual.importReport(ctx, input, { database }),
  };
});
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const { GET: templateRoute } = await import("../../src/app/api/import-templates/[kind]/route");
const { GET: reportRoute } =
  await import("../../src/app/api/import-batches/[batchId]/report/route");

afterAll(() => pool.end());

let org: Org;
let other: Org;
let deps: Deps;
let propertyId: string;
let batchId: string;
const staff: Record<string, string> = {};

const template = (kind: string, format: string, slug = org.slug) =>
  templateRoute(
    new Request(`http://localhost/api/import-templates/${kind}?format=${format}&org=${slug}`),
    { params: Promise.resolve({ kind }) } as never,
  );
const report = (id: string, slug = org.slug) =>
  reportRoute(new Request(`http://localhost/api/import-batches/${id}/report?org=${slug}`), {
    params: Promise.resolve({ batchId: id }),
  } as never);

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-routes");
  other = await newOrg("imp-routes-other");
  propertyId = (await newProperty(org, "ROUTE", 2)).propertyId;
  for (const role of ["warden", "accountant", "maintenance"] as const) {
    staff[role] = (await newStaff(org, role)).userId;
  }
  // A resident's membership (the portal's, not the staff app's): no staff context resolves.
  const residentUserId = `resident-routes-${next()}-${org.slug}`;
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  await admin.query(
    `insert into "user" (id, name, email, email_verified) values ($1, $1, $2, true)`,
    [residentUserId, `${residentUserId}@routes.example`],
  );
  await admin.query(
    `insert into memberships (org_id, user_id, role, all_properties) values ($1, $2, 'resident', true)`,
    [org.orgId, residentUserId],
  );
  await admin.end();
  staff.resident = residentUserId;
  state.userId = org.ownerId;
  batchId = await validatedBatch(org.ownerCtx, deps, {
    kind: "residents",
    propertyId,
    bytes: csv(["Full name", "Phone"], [["Route Person", String(9_700_000_000 + next())]]),
  });
});

describe("templates (AC1)", () => {
  const kinds = IMPORT_KINDS.filter((kind) => fieldsOf(kind).length > 0);

  // AC1
  it("has a template for every kind that has fields", () => {
    expect(kinds).toContain("residents");
  });

  for (const kind of kinds) {
    // AC1
    it(`${kind}: the CSV holds the headers in order, the example row, and parses to no rows`, async () => {
      state.userId = org.ownerId;
      const response = await template(kind, "csv");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toContain("attachment");
      const bytes = new Uint8Array(await response.arrayBuffer());
      const sheet = readCsv(bytes);
      expect(sheet.headers).toEqual(fieldsOf(kind).map((field) => field.header));
      expect(sheet.rows).toHaveLength(1);
      expect(sheet.rows[0]!.cells).toEqual(exampleRow(kind));
      expect(isExampleRow(kind, sheet.headers, sheet.rows[0]!.cells)).toBe(true);
    });

    // AC1
    it(`${kind}: the XLSX has the Import and Notes sheets and parses to no rows`, async () => {
      state.userId = org.ownerId;
      const response = await template(kind, "xlsx");
      expect(response.status).toBe(200);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(bytes) as never);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Import", "Notes"]);
      const notes = workbook.worksheets[1]!;
      expect(notes.rowCount).toBe(fieldsOf(kind).length + 1);
      const sheet = await readXlsx(bytes);
      expect(sheet.headers).toEqual(fieldsOf(kind).map((field) => field.header));
      expect(sheet.rows[0]!.cells).toEqual(exampleRow(kind));
    });

    // AC1
    it(`${kind}: uploading the unchanged template gives zero data rows`, async () => {
      state.userId = org.ownerId;
      for (const format of ["csv", "xlsx"] as const) {
        const bytes = new Uint8Array(await (await template(kind, format)).arrayBuffer());
        const up = await upload(org.ownerCtx, deps, {
          kind,
          propertyId,
          bytes,
          fileName: `t.${format}`,
          contentType: format === "csv" ? CSV_TYPE : XLSX_TYPE,
        });
        await work(org.orgId, up.jobId, deps);
        const stored = await batchRow(org.orgId, up.batchId);
        expect([format, stored.status, stored.row_count]).toEqual([format, "parsed", 0]);
        expect(await rowsOf(org.orgId, up.batchId)).toEqual([]);
      }
    });
  }

  // AC1
  it("answers an accountant 404 for the residents template, and every other caller the same 404", async () => {
    state.userId = staff.accountant!;
    expect((await template("opening_balances", "csv")).status).toBe(200);
    expect((await template("opening_balances", "xlsx")).status).toBe(200);
    expect((await template("residents", "csv")).status).toBe(404);
    expect((await template("inventory", "xlsx")).status).toBe(404);
    for (const role of ["warden", "maintenance", "resident"]) {
      state.userId = staff[role]!;
      expect([role, (await template("residents", "csv")).status]).toEqual([role, 404]);
    }
    state.userId = null;
    expect((await template("residents", "csv")).status).toBe(404);
    // Another organisation's slug, for a member of neither it nor this one.
    state.userId = other.ownerId;
    expect((await template("residents", "csv")).status).toBe(404);
    // An unknown kind and an unknown format.
    state.userId = org.ownerId;
    expect((await template("rooms", "csv")).status).toBe(404);
    expect((await template("residents", "pdf")).status).toBe(404);
    const noOrg = await templateRoute(
      new Request("http://localhost/api/import-templates/residents?format=csv"),
      { params: Promise.resolve({ kind: "residents" }) } as never,
    );
    expect(noOrg.status).toBe(404);
  });
});

describe("report route (AC6, AC11)", () => {
  // AC6
  it("serves the CSV to an owner, and the same 404 to everyone else", async () => {
    state.userId = org.ownerId;
    const ok = await report(batchId);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/csv");
    const bytes = new Uint8Array(await ok.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toMatch(/^Row,Outcome/);
    for (const role of ["warden", "accountant", "maintenance", "resident"]) {
      state.userId = staff[role]!;
      expect([role, (await report(batchId)).status]).toEqual([role, 404]);
    }
    state.userId = null;
    expect((await report(batchId)).status).toBe(404);
    state.userId = other.ownerId;
    expect((await report(batchId)).status).toBe(404);
    expect((await report(batchId, other.slug)).status).toBe(404);
    state.userId = org.ownerId;
    expect((await report("not-a-uuid")).status).toBe(404);
  });
});
