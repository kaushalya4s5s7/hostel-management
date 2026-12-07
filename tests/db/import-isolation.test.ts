import { Client } from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  commitImport,
  confirmImportUpload,
  continueImport,
  getImport,
  listImportRows,
  requestImportUpload,
  runDryRun,
  setImportMapping,
} from "@/server/imports";
import { withTenant } from "@/server/db/tenant";
import { newBigOrg, newProperty } from "../support/allocation";
import { adminDatabaseUrl } from "../support/database";
import { csv, importDeps, RESIDENT_HEADER, validatedBatch, type Deps } from "../support/imports";
import { codeOf, database, next, pool, type Org } from "../support/inventory";

/** Bulk import tenant isolation (bulk-import-01, AC12, invariant 5). */
afterAll(() => pool.end());

let a: Org;
let b: Org;
let propertyA: string;
let propertyB: string;
let batchA: string;
let deps: Deps;

beforeAll(async () => {
  deps = await importDeps();
  a = await newBigOrg("imp-iso-a");
  b = await newBigOrg("imp-iso-b");
  propertyA = (await newProperty(a, "ISOA", 2)).propertyId;
  propertyB = (await newProperty(b, "ISOB", 2)).propertyId;
  batchA = await validatedBatch(a.ownerCtx, deps, {
    kind: "residents",
    propertyId: propertyA,
    bytes: csv(RESIDENT_HEADER, [["Iso Person", String(9_500_000_000 + next()), "", "", ""]]),
  });
});

describe("import tables and tenants (AC12)", () => {
  // AC12
  it("has RLS enabled and forced on both tables", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    const { rows } = await admin.query<{ relname: string; on: boolean; forced: boolean }>(
      `select relname, relrowsecurity as on, relforcerowsecurity as forced from pg_class
        where relname in ('import_batches', 'import_rows') order by relname`,
    );
    await admin.end();
    expect(rows).toEqual([
      { relname: "import_batches", on: true, forced: true },
      { relname: "import_rows", on: true, forced: true },
    ]);
  });

  // AC12
  it("hides org A's batches and rows inside org B, and refuses inserts, updates and claims", async () => {
    await withTenant(
      b,
      async (tx) => {
        const batches = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from import_batches where id = ${batchA}`,
        );
        expect(batches.rows[0]!.n).toBe(0);
        const rows = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from import_rows where batch_id = ${batchA}`,
        );
        expect(rows.rows[0]!.n).toBe(0);
        const updated = await tx.execute(
          sql`update import_batches set status = 'cancelled' where id = ${batchA}`,
        );
        expect(updated.rowCount).toBe(0);
        const rowsUpdated = await tx.execute(
          sql`update import_rows set outcome = 'invalid' where batch_id = ${batchA}`,
        );
        expect(rowsUpdated.rowCount).toBe(0);
      },
      database,
    );
    await expect(
      withTenant(
        b,
        (tx) =>
          tx.execute(sql`insert into import_batches
            (org_id, property_id, kind, file_name, content_type, size_bytes, created_by, created_role)
            values (${a.orgId}, ${propertyA}, 'residents', 'x.csv', 'text/csv', 1, ${b.ownerId}, 'owner')`),
        database,
      ),
    ).rejects.toThrow();
  });

  // AC12
  it("answers NOT_FOUND to every action and read given org A's batch as a member of org B", async () => {
    const own = deps;
    expect(await codeOf(confirmImportUpload(b.ownerCtx, { batchId: batchA }, own))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(setImportMapping(b.ownerCtx, { batchId: batchA, mapping: {} }, own))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(runDryRun(b.ownerCtx, { batchId: batchA }, own))).toBe("NOT_FOUND");
    expect(await codeOf(commitImport(b.ownerCtx, { batchId: batchA }, own))).toBe("NOT_FOUND");
    expect(await codeOf(continueImport(b.ownerCtx, { batchId: batchA }, own))).toBe("NOT_FOUND");
    expect(await codeOf(getImport(b.ownerCtx, { batchId: batchA }, own))).toBe("NOT_FOUND");
    expect(await codeOf(listImportRows(b.ownerCtx, { batchId: batchA }, own))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        requestImportUpload(
          b.ownerCtx,
          {
            kind: "residents",
            propertyId: propertyA,
            fileName: "a.csv",
            contentType: "text/csv",
            sizeBytes: 5,
          },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    // org B's own property still works.
    expect(
      await codeOf(
        requestImportUpload(
          b.ownerCtx,
          {
            kind: "residents",
            propertyId: propertyB,
            fileName: "b.csv",
            contentType: "text/csv",
            sizeBytes: 5,
          },
          deps,
        ),
      ),
    ).toBe("ok");
  });
});
