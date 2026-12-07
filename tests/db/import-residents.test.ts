import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commitImport, runDryRun, setImportMapping } from "@/server/imports";
import { newBigOrg, newProperty } from "../support/allocation";
import {
  auditRows,
  batchRow,
  committedBatch,
  csv,
  importDeps,
  importStorage,
  RESIDENT_HEADER,
  residentsOf,
  rowsOf,
  tenantCounts,
  upload,
  validatedBatch,
  work,
  type Deps,
} from "../support/imports";
import { adminDatabaseUrl } from "../support/database";
import { codeOf, next, pool, type Org } from "../support/inventory";
import { Client } from "pg";

/**
 * Bulk import, the tracer (bulk-import-01): AC2 upload and confirm, AC4 residents from a CSV end
 * to end with a dry run that writes nothing.
 */
afterAll(() => pool.end());

const phone = () => String(9_300_000_000 + next());

let org: Org;
let propertyId: string;
let deps: Deps;

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp1");
  propertyId = (await newProperty(org, "IMP1", 2)).propertyId;
});

describe("upload and confirm (AC2)", () => {
  // AC2
  it("refuses a .pdf, an unknown type and a size over the limit, and creates no batch", async () => {
    const small = await importDeps({ IMPORT_MAX_BYTES: 2048 });
    const base = { kind: "residents" as const, propertyId, sizeBytes: 100 };
    const { requestImportUpload } = await import("@/server/imports");
    expect(
      await codeOf(
        requestImportUpload(
          org.ownerCtx,
          { ...base, fileName: "list.pdf", contentType: "application/pdf" },
          small,
        ),
      ),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(
      await codeOf(
        requestImportUpload(
          org.ownerCtx,
          { ...base, fileName: "list.csv", contentType: "image/png" },
          small,
        ),
      ),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
    expect(
      await codeOf(
        requestImportUpload(
          org.ownerCtx,
          { ...base, fileName: "list.csv", contentType: "text/csv", sizeBytes: 2049 },
          small,
        ),
      ),
    ).toBe("FILE_TOO_LARGE");
    const counts = await tenantCounts(org.orgId);
    expect(counts.import_batches).toBe(0);
  });

  // AC2
  it("stores the file under org/<orgId>/<uuid>, never with the file name", async () => {
    const bytes = csv(RESIDENT_HEADER, [["Key Shape", phone(), "", "", ""]]);
    const confirmed = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes,
      fileName: "secret-name-of-file.csv",
    });
    const row = await batchRow(org.orgId, confirmed.batchId);
    expect(row.storage_key).toMatch(new RegExp(`^org/${org.orgId}/[0-9a-f-]{36}$`));
    expect(row.storage_key).not.toContain("secret");
    expect(row.status).toBe("uploaded");
    expect(row.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(confirmed.existing).toBe(false);
    expect((await auditRows(org.orgId, "import_batch.created")).length).toBeGreaterThan(0);
  });

  // AC2
  it("answers UPLOAD_MISSING when nothing was uploaded", async () => {
    const { requestImportUpload, confirmImportUpload } = await import("@/server/imports");
    const ticket = await requestImportUpload(
      org.ownerCtx,
      {
        kind: "residents",
        propertyId,
        fileName: "never.csv",
        contentType: "text/csv",
        sizeBytes: 10,
      },
      deps,
    );
    expect(await codeOf(confirmImportUpload(org.ownerCtx, { batchId: ticket.batchId }, deps))).toBe(
      "UPLOAD_MISSING",
    );
  });

  // AC2
  it("answers UPLOAD_MISMATCH for a CSV with NUL bytes or invalid UTF-8, and deletes the object", async () => {
    const storage = await importStorage();
    for (const bytes of [
      new Uint8Array([0x61, 0x2c, 0x62, 0x0a, 0x31, 0x00, 0x32]),
      new Uint8Array([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe, 0xfd]),
    ]) {
      const { requestImportUpload, confirmImportUpload } = await import("@/server/imports");
      const ticket = await requestImportUpload(
        org.ownerCtx,
        {
          kind: "residents",
          propertyId,
          fileName: "bad.csv",
          contentType: "text/csv",
          sizeBytes: bytes.length,
        },
        deps,
      );
      await storage.acceptUpload(ticket.upload.fields.token!, "text/csv", bytes);
      const before = await batchRow(org.orgId, ticket.batchId);
      expect(
        await codeOf(confirmImportUpload(org.ownerCtx, { batchId: ticket.batchId }, deps)),
      ).toBe("UPLOAD_MISMATCH");
      const key = before.storage_key!;
      expect((await storage.readHead(key, 4)).exists).toBe(false);
      expect((await batchRow(org.orgId, ticket.batchId)).row_count).toBe(0);
    }
  });
});

describe("residents end to end (AC4)", () => {
  // AC4
  it("dry-runs 5 rows to 3 valid and 2 invalid, writing nothing, then commits the 3", async () => {
    const rows = [
      ["Asha Verma", phone(), "asha@example.com", "passport", "P1234567"],
      ["Bala Nair", phone(), "", "", ""],
      ["Chitra Rao", phone(), "chitra@example.com", "none", ""],
      ["Dev Kumar", "12345", "", "", ""],
      ["Esha Roy", phone(), "", "Aadhaar", "123412341234"],
    ];
    const text = csv(RESIDENT_HEADER, rows);
    const uploaded = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: text,
    });
    await work(org.orgId, uploaded.jobId, deps);
    const parsed = await batchRow(org.orgId, uploaded.batchId);
    expect(parsed.status).toBe("parsed");
    expect(parsed.row_count).toBe(5);
    expect(parsed.mapping).toMatchObject({ "Full name": "fullName", Phone: "phone" });

    // No ID number is staged beyond its last 4 (and a 12-digit one not even that).
    const staged = JSON.stringify(await rowsOf(org.orgId, uploaded.batchId));
    expect(staged).not.toContain("P1234567");
    expect(staged).not.toContain("123412341234");

    await setImportMapping(
      org.ownerCtx,
      { batchId: uploaded.batchId, mapping: parsed.mapping! },
      deps,
    );
    // The dry run's footprint: every table with an org_id except the batch's own rows and jobs.
    const before = await tenantCounts(org.orgId, ["import_batches", "import_rows", "jobs"]);
    const dry = await runDryRun(org.ownerCtx, { batchId: uploaded.batchId }, deps);
    await work(org.orgId, dry.jobId, deps);
    const after = await tenantCounts(org.orgId, ["import_batches", "import_rows", "jobs"]);
    expect(after).toEqual(before);

    const validated = await batchRow(org.orgId, uploaded.batchId);
    expect(validated.status).toBe("validated");
    expect(validated.counts).toMatchObject({ rows: 5, valid: 3, invalid: 2, duplicate: 0 });
    const staged2 = await rowsOf(org.orgId, uploaded.batchId);
    expect(staged2.map((r) => r.outcome)).toEqual([
      "valid",
      "valid",
      "valid",
      "invalid",
      "invalid",
    ]);
    expect(staged2[3]!.errors.map((e) => [e.field, e.code])).toEqual([["phone", "INVALID_FORMAT"]]);
    expect(staged2[4]!.errors.map((e) => e.code)).toContain("AADHAAR_NOT_ALLOWED");

    const done = await committedBatch(org.ownerCtx, deps, uploaded.batchId);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 3, failed: 2 });
    expect(done.storage_key).toBeNull();

    const residents = (await residentsOf(org.orgId)).filter((r) =>
      ["Asha Verma", "Bala Nair", "Chitra Rao"].includes(r.full_name),
    );
    expect(residents).toHaveLength(3);
    for (const resident of residents) {
      expect(resident.status).toBe("prospect");
      expect(resident.preferred_property_id).toBe(propertyId);
    }
    expect(residents.find((r) => r.full_name === "Asha Verma")!.id_doc_last4).toBe("4567");

    const created = (await auditRows(org.orgId, "resident.created")).filter(
      (row) => row.after?.importBatchId === uploaded.batchId,
    );
    expect(created).toHaveLength(3);
    for (const row of created) {
      expect(row.actor_user_id).toBe(org.ownerId);
      expect(JSON.stringify(row.after)).not.toContain("P1234567");
    }
    const committedAudit = (await auditRows(org.orgId, "import_batch.committed")).filter(
      (row) => row.entity_id === uploaded.batchId,
    );
    expect(committedAudit).toHaveLength(1);
  });

  // AC4
  it("refuses a commit before the dry run, and a mapping without a required field", async () => {
    const uploaded = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, [["Fay Iyer", phone(), "", "", ""]]),
    });
    await work(org.orgId, uploaded.jobId, deps);
    expect(await codeOf(commitImport(org.ownerCtx, { batchId: uploaded.batchId }, deps))).toBe(
      "BATCH_NOT_VALIDATED",
    );
    expect(
      await codeOf(
        setImportMapping(
          org.ownerCtx,
          { batchId: uploaded.batchId, mapping: { "Full name": "fullName" } },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(await codeOf(runDryRun(org.ownerCtx, { batchId: uploaded.batchId }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC4
  it("a second commit call while committing or after committed enqueues nothing more", async () => {
    const batchId = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, [["Gita Shah", phone(), "", "", ""]]),
    });
    const first = await commitImport(org.ownerCtx, { batchId }, deps);
    const second = await commitImport(org.ownerCtx, { batchId }, deps);
    expect(second.jobId).toBe(first.jobId);
    await work(org.orgId, first.jobId, deps);
    const third = await commitImport(org.ownerCtx, { batchId }, deps);
    expect(third.status).toBe("committed");
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    const { rows } = await admin.query(
      `select count(*)::int as n from jobs where org_id = $1 and dedup_key like $2`,
      [org.orgId, `import:commit:${batchId}%`],
    );
    await admin.end();
    expect(rows[0].n).toBe(1);
  });
});
