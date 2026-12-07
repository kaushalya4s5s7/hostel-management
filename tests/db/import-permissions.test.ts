import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_ROLES } from "@/lib/roles";
import type { AuthzCtx } from "@/server/identity/authorize";
import { roleAllows, SUPPORT_VIEW_PERMISSIONS } from "@/server/identity/permissions";
import {
  cancelImport,
  commitImport,
  confirmImportUpload,
  continueImport,
  getImport,
  importReport,
  importTemplate,
  listImportRows,
  listImports,
  requestImportUpload,
  runDryRun,
  setImportMapping,
  setRowResolutions,
} from "@/server/imports";
import { newBigOrg, newPortalResident, newProperty } from "../support/allocation";
import {
  csv,
  importDeps,
  RESIDENT_HEADER,
  tenantCounts,
  validatedBatch,
  type Deps,
} from "../support/imports";
import { codeOf, newStaff, next, pool, type Org } from "../support/inventory";

/**
 * Bulk import permissions (bulk-import-05, AC11; doc 03 §3.5): every role against every import
 * action, read and route service. Owner and admin: every kind. Accountant: opening balances
 * only. Warden, maintenance, resident: nothing. A property outside the scope is NOT_FOUND, a
 * support operator is refused, and nothing is written on a refusal.
 */
afterAll(() => pool.end());

let org: Org;
let deps: Deps;
let p: string;
let q: string;
const ctxs = {} as Record<string, AuthzCtx>;
const batch = {} as Record<"residentsP" | "residentsQ" | "openingP" | "inventoryP", string>;

const OPENING_HEADER = ["Resident phone", "Amount due"];
const SETTINGS = { cutoverDate: "2027-01-01", source: "Old register", note: "Note" };
const phone = () => String(9_200_000_000 + next());

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-perm");
  p = (await newProperty(org, "PERMP", 2)).propertyId;
  q = (await newProperty(org, "PERMQ", 2)).propertyId;
  ctxs.owner = org.ownerCtx;
  ctxs.admin = (await newStaff(org, "admin", "all")).ctx;
  ctxs.adminP = (await newStaff(org, "admin", [p])).ctx;
  ctxs.accountant = (await newStaff(org, "accountant", "all")).ctx;
  ctxs.warden = (await newStaff(org, "warden", "all")).ctx;
  ctxs.maintenance = (await newStaff(org, "maintenance", "all")).ctx;
  ctxs.resident = (await newPortalResident(org, "Perm")).ctx;
  ctxs.support = {
    ...org.ownerCtx,
    support: { until: new Date(Date.now() + 3_600_000), grantId: randomUUID() },
  } as AuthzCtx;
  const resident = (propertyId: string) =>
    validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, [["Perm Person", phone(), "", "", ""]]),
    });
  batch.residentsP = await resident(p);
  batch.residentsQ = await resident(q);
  batch.inventoryP = batch.residentsP;
  batch.openingP = await validatedBatch(org.ownerCtx, deps, {
    kind: "opening_balances",
    propertyId: p,
    bytes: csv(OPENING_HEADER, [["9111111111", "100"]]),
    settings: SETTINGS,
  });
});

/** Every import service as a caller would call it, on the given batch. */
function calls(
  ctx: AuthzCtx,
  batchId: string,
  propertyId: string,
  kind: "residents" | "opening_balances",
) {
  const template = { kind, format: "csv" };
  return {
    requestImportUpload: () =>
      requestImportUpload(
        ctx,
        { kind, propertyId, fileName: "a.csv", contentType: "text/csv", sizeBytes: 5 },
        deps,
      ),
    confirmImportUpload: () => confirmImportUpload(ctx, { batchId }, deps),
    setImportMapping: () => setImportMapping(ctx, { batchId, mapping: {} }, deps),
    runDryRun: () => runDryRun(ctx, { batchId }, deps),
    setRowResolutions: () => setRowResolutions(ctx, { batchId, all: "skip" }, deps),
    commitImport: () => commitImport(ctx, { batchId }, deps),
    cancelImport: () => cancelImport(ctx, { batchId }, deps),
    continueImport: () => continueImport(ctx, { batchId }, deps),
    getImport: () => getImport(ctx, { batchId }, deps),
    listImportRows: () => listImportRows(ctx, { batchId }, deps),
    importReport: () => importReport(ctx, { batchId }, deps),
    importTemplate: () => importTemplate(ctx, template),
  };
}

const READS = ["getImport", "listImportRows", "importReport", "importTemplate"];

/** The actions that change a batch's state for good: an allowed caller runs them separately. */
const STATEFUL = ["cancelImport", "commitImport", "runDryRun"];

async function codesOf(
  ctx: AuthzCtx,
  batchId: string,
  propertyId: string,
  kind: "residents" | "opening_balances",
  options: { skipStateful?: boolean } = {},
) {
  const out: Record<string, string> = {};
  for (const [name, call] of Object.entries(calls(ctx, batchId, propertyId, kind))) {
    if (options.skipStateful && STATEFUL.includes(name)) continue;
    out[name] = await codeOf(call());
  }
  return out;
}

describe("import.manage (AC11)", () => {
  // AC11
  it("is a write permission held by owner, admin and accountant, and not visible to support", () => {
    for (const role of ORG_ROLES) {
      expect([role, roleAllows(role, "import.manage")]).toEqual([
        role,
        ["owner", "admin", "accountant"].includes(role),
      ]);
    }
    expect(SUPPORT_VIEW_PERMISSIONS).not.toContain("import.manage");
  });

  // AC11
  it("lets owner and admin do everything for every kind, in scope", async () => {
    for (const who of ["owner", "admin", "adminP"]) {
      for (const [kind, batchId] of [
        ["residents", batch.residentsP],
        ["opening_balances", batch.openingP],
      ] as const) {
        const codes = await codesOf(ctxs[who]!, batchId, p, kind, { skipStateful: true });
        for (const [name, code] of Object.entries(codes)) {
          expect([
            who,
            kind,
            name,
            ["FORBIDDEN", "NOT_FOUND", "ORG_READ_ONLY"].includes(code),
          ]).toEqual([who, kind, name, false]);
        }
      }
    }
  });

  // AC11
  it("lets owner, admin and accountant re-run, commit and cancel their own batches", async () => {
    const fresh = async (who: string, kind: "residents" | "opening_balances") =>
      kind === "residents"
        ? validatedBatch(ctxs[who]!, deps, {
            kind,
            propertyId: p,
            bytes: csv(RESIDENT_HEADER, [["Fresh Person", phone(), "", "", ""]]),
          })
        : validatedBatch(ctxs[who]!, deps, {
            kind,
            propertyId: p,
            bytes: csv(OPENING_HEADER, [[phone(), "100"]]),
            settings: SETTINGS,
          });
    for (const who of ["owner", "admin", "adminP"]) {
      const id = await fresh(who, "residents");
      expect([who, await codeOf(runDryRun(ctxs[who]!, { batchId: id }, deps))]).toEqual([
        who,
        "ok",
      ]);
      const other = await fresh(who, "residents");
      expect([who, await codeOf(cancelImport(ctxs[who]!, { batchId: other }, deps))]).toEqual([
        who,
        "ok",
      ]);
      const third = await fresh(who, "residents");
      expect([who, await codeOf(commitImport(ctxs[who]!, { batchId: third }, deps))]).toEqual([
        who,
        "ok",
      ]);
    }
    const id = await fresh("accountant", "opening_balances");
    expect(await codeOf(runDryRun(ctxs.accountant!, { batchId: id }, deps))).toBe("ok");
    const other = await fresh("accountant", "opening_balances");
    expect(await codeOf(cancelImport(ctxs.accountant!, { batchId: other }, deps))).toBe("ok");
  });

  // AC11
  it("lets an accountant use opening balances only: FORBIDDEN for the other kinds, 404 for their reads", async () => {
    const allowed = await codesOf(ctxs.accountant!, batch.openingP, p, "opening_balances", {
      skipStateful: true,
    });
    for (const [name, code] of Object.entries(allowed)) {
      expect([name, ["FORBIDDEN", "NOT_FOUND", "ORG_READ_ONLY"].includes(code)]).toEqual([
        name,
        false,
      ]);
    }
    const refused = await codesOf(ctxs.accountant!, batch.residentsP, p, "residents");
    for (const [name, code] of Object.entries(refused)) {
      // The template and the batch reads answer 404 (the same as an unknown id).
      const expected = READS.includes(name) ? "NOT_FOUND" : "FORBIDDEN";
      expect([name, code]).toEqual([name, expected]);
    }
    expect(
      await codeOf(
        requestImportUpload(
          ctxs.accountant!,
          {
            kind: "inventory",
            propertyId: p,
            fileName: "a.csv",
            contentType: "text/csv",
            sizeBytes: 5,
          },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect([
      ...new Set((await listImports(ctxs.accountant!, {}, deps)).batches.map((b) => b.kind)),
    ]).toEqual(["opening_balances"]);
  });

  // AC11
  it("refuses warden, maintenance and resident everywhere, and a support operator too", async () => {
    for (const who of ["warden", "maintenance", "resident", "support"]) {
      const codes = await codesOf(ctxs[who]!, batch.residentsP, p, "residents");
      for (const [name, code] of Object.entries(codes)) {
        // The template route's service answers every refusal as a 404.
        expect([who, name, code]).toEqual([
          who,
          name,
          name === "importTemplate" ? "NOT_FOUND" : "FORBIDDEN",
        ]);
      }
      expect([who, await codeOf(listImports(ctxs[who]!, {}, deps))]).toEqual([who, "FORBIDDEN"]);
    }
  });

  // AC11
  it("answers NOT_FOUND to an admin scoped to P for a batch or an upload of property Q", async () => {
    const codes = await codesOf(ctxs.adminP!, batch.residentsQ, q, "residents");
    for (const [name, code] of Object.entries(codes)) {
      // The template has no property: it is allowed.
      expect([name, code]).toEqual([name, name === "importTemplate" ? "ok" : "NOT_FOUND"]);
    }
    expect((await listImports(ctxs.adminP!, {}, deps)).batches.map((b) => b.id)).not.toContain(
      batch.residentsQ,
    );
  });

  // AC11
  it("writes nothing on any refusal", async () => {
    const before = await tenantCounts(org.orgId);
    for (const who of ["warden", "maintenance", "resident", "support"]) {
      await codesOf(ctxs[who]!, batch.residentsP, p, "residents");
    }
    await codesOf(ctxs.accountant!, batch.residentsP, p, "residents");
    await codesOf(ctxs.adminP!, batch.residentsQ, q, "residents");
    expect(await tenantCounts(org.orgId)).toEqual(before);
  });
});
