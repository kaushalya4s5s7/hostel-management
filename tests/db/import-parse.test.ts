import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestImportUpload, confirmImportUpload, setImportMapping } from "@/server/imports";
import { newBigOrg, newProperty } from "../support/allocation";
import {
  batchRow,
  committedBatch,
  csv,
  importDeps,
  importStorage,
  rowsOf,
  upload,
  validatedBatch,
  work,
  XLSX_TYPE,
  type Deps,
} from "../support/imports";
import { codeOf, fieldErrorsOf, next, pool, type Org } from "../support/inventory";

/**
 * Bulk import parsing and mapping (bulk-import-02): AC3 (CSV and XLSX give the same rows,
 * formulas are not evaluated, blank rows dropped, row numbers as in the spreadsheet, the row
 * limit, the mapping proposal and its rules) and AC2's zip bomb.
 */
afterAll(() => pool.end());

let org: Org;
let propertyId: string;
let deps: Deps;
const phone = () => String(9_600_000_000 + next());

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-parse");
  propertyId = (await newProperty(org, "PARSE", 2)).propertyId;
});

async function mappingMessage(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e as { fieldErrors?: { mapping?: string[] } },
  );
  return error?.fieldErrors?.mapping?.[0] ?? "";
}

async function xlsxBytes(
  rows: (string | number | Date | { formula: string; result: number } | null)[][],
) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");
  rows.forEach((row, index) => {
    // A null row is a blank row: its number is still taken.
    if (row.length === 0) return;
    row.forEach((value, column) => {
      sheet.getRow(index + 1).getCell(column + 1).value = value as ExcelJS.CellValue;
    });
  });
  workbook.addWorksheet("Other").addRow(["not read"]);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

describe("parse (AC3)", () => {
  // AC3
  it("gives identical import rows for a CSV with a BOM, quotes and line breaks and for the XLSX", async () => {
    const p1 = phone();
    const p2 = phone();
    const header = ["Full name", "Phone", "Notes"];
    const csvText =
      "﻿" + csv(header, [["Verma, Asha", p1, "Line one\nLine two"], [], ['Nair "B"', p2, "2"]]);
    // The CSV helper writes an empty record as an empty line: row 3 is blank.
    const csvBatch = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csvText,
      fileName: "same.csv",
    });
    await work(org.orgId, csvBatch.jobId, deps);

    const xlsx = await xlsxBytes([
      header,
      ["Verma, Asha", p1, "Line one\nLine two"],
      [],
      ['Nair "B"', p2, { formula: "1+1", result: 2 }],
    ]);
    const xlsxBatch = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: xlsx,
      fileName: "same.xlsx",
      contentType: XLSX_TYPE,
    });
    await work(org.orgId, xlsxBatch.jobId, deps);

    const fromCsv = await rowsOf(org.orgId, csvBatch.batchId);
    const fromXlsx = await rowsOf(org.orgId, xlsxBatch.batchId);
    expect(fromCsv.map((r) => [r.row_number, r.data])).toEqual(
      fromXlsx.map((r) => [r.row_number, r.data]),
    );
    // Row numbers are the spreadsheet's: header 1, blank row 3 dropped.
    expect(fromCsv.map((r) => r.row_number)).toEqual([2, 4]);
    expect(fromXlsx[1]!.data.Notes).toBe("2");
    expect((await batchRow(org.orgId, xlsxBatch.batchId)).headers).toEqual(header);
  });

  // AC3
  it("stores a date cell as a calendar date and never evaluates a formula", async () => {
    const xlsx = await xlsxBytes([
      ["Full name", "Phone", "Notes"],
      ["Date Person", phone(), new Date("2027-01-01T00:00:00Z")],
      ["Formula Person", phone(), { formula: "SUM(1,2)", result: 3 }],
    ]);
    const batch = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: xlsx,
      fileName: "dates.xlsx",
      contentType: XLSX_TYPE,
    });
    await work(org.orgId, batch.jobId, deps);
    const rows = await rowsOf(org.orgId, batch.batchId);
    expect(rows.map((r) => r.data.Notes)).toEqual(["2027-01-01", "3"]);
  });

  // AC3
  it("fails a file with more rows than IMPORT_MAX_ROWS with TOO_MANY_ROWS and keeps no rows", async () => {
    const small = await importDeps({ IMPORT_MAX_ROWS: 3 });
    const rows = [1, 2, 3, 4].map((n) => [`Many ${n}`, phone()]);
    const batch = await upload(org.ownerCtx, small, {
      kind: "residents",
      propertyId,
      bytes: csv(["Full name", "Phone"], rows),
    });
    await work(org.orgId, batch.jobId, small);
    const stored = await batchRow(org.orgId, batch.batchId);
    expect(stored.status).toBe("failed");
    expect(stored.last_error).toBe("TOO_MANY_ROWS");
    expect(await rowsOf(org.orgId, batch.batchId)).toEqual([]);
    // Exactly at the limit is fine.
    const ok = await upload(org.ownerCtx, small, {
      kind: "residents",
      propertyId,
      bytes: csv(["Full name", "Phone"], rows.slice(0, 3)),
    });
    await work(org.orgId, ok.jobId, small);
    expect((await batchRow(org.orgId, ok.batchId)).status).toBe("parsed");
  });

  // AC3
  it("proposes a mapping for template headers in another case or with spaces", async () => {
    const batch = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(
        ["FULL  NAME", " phone ", "E-mail", "Emergency Contact Name", "Other thing"],
        [["Prop Person", phone(), "", "", ""]],
      ),
    });
    await work(org.orgId, batch.jobId, deps);
    expect((await batchRow(org.orgId, batch.batchId)).mapping).toEqual({
      "FULL  NAME": "fullName",
      phone: "phone",
      "E-mail": "email",
      "Emergency Contact Name": "emergencyName",
    });
  });
});

describe("mapping rules (AC3)", () => {
  // AC3
  it("refuses a mapping without a required field, or with one field twice, naming it", async () => {
    const batch = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(["Name", "Mobile", "Alt"], [["Map Person", phone(), phone()]]),
    });
    await work(org.orgId, batch.jobId, deps);
    const missing = setImportMapping(
      org.ownerCtx,
      { batchId: batch.batchId, mapping: { Name: "fullName" } },
      deps,
    );
    expect(await fieldErrorsOf(missing)).toEqual(["mapping"]);
    expect(
      await mappingMessage(
        setImportMapping(
          org.ownerCtx,
          { batchId: batch.batchId, mapping: { Name: "fullName" } },
          deps,
        ),
      ),
    ).toContain("Phone");
    expect(
      await mappingMessage(
        setImportMapping(
          org.ownerCtx,
          {
            batchId: batch.batchId,
            mapping: { Name: "fullName", Mobile: "phone", Alt: "phone" },
          },
          deps,
        ),
      ),
    ).toContain("Phone");
    expect(
      await codeOf(
        setImportMapping(
          org.ownerCtx,
          { batchId: batch.batchId, mapping: { Name: "fullName", Mobile: "phone", Nope: "email" } },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  // AC3
  it("clears the dry-run results when a validated batch is mapped again", async () => {
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(["Full name", "Phone"], [["Remap Person", phone()]]),
    });
    expect((await batchRow(org.orgId, id)).status).toBe("validated");
    expect((await rowsOf(org.orgId, id))[0]!.outcome).toBe("valid");
    await setImportMapping(
      org.ownerCtx,
      { batchId: id, mapping: { "Full name": "fullName", Phone: "phone" } },
      deps,
    );
    const after = await batchRow(org.orgId, id);
    expect(after.status).toBe("mapped");
    expect(after.counts).toBeNull();
    const row = (await rowsOf(org.orgId, id))[0]!;
    expect([row.outcome, row.norm, row.errors]).toEqual(["pending", null, []]);
    // A mapped batch can be committed only after another dry run.
    expect(await codeOf(committedBatch(org.ownerCtx, deps, id).then(() => null))).toBe(
      "BATCH_NOT_VALIDATED",
    );
  });
});

describe("a zip bomb (AC2)", () => {
  // AC2
  it("refuses an .xlsx that uncompresses beyond IMPORT_MAX_UNCOMPRESSED_BYTES and deletes the object", async () => {
    const limited = await importDeps({ IMPORT_MAX_UNCOMPRESSED_BYTES: 2048 });
    const bomb = zipSync({ "a.txt": new Uint8Array(100_000) });
    expect(bomb.length).toBeLessThan(2048);
    const ticket = await requestImportUpload(
      org.ownerCtx,
      {
        kind: "residents",
        propertyId,
        fileName: "bomb.xlsx",
        contentType: XLSX_TYPE,
        sizeBytes: bomb.length,
      },
      limited,
    );
    const storage = await importStorage();
    await storage.acceptUpload(ticket.upload.fields.token!, XLSX_TYPE, bomb);
    const key = (await batchRow(org.orgId, ticket.batchId)).storage_key!;
    expect(
      await codeOf(confirmImportUpload(org.ownerCtx, { batchId: ticket.batchId }, limited)),
    ).toBe("UPLOAD_MISMATCH");
    expect((await storage.readHead(key, 4)).exists).toBe(false);
    expect((await batchRow(org.orgId, ticket.batchId)).row_count).toBe(0);
  });

  // AC2
  it("refuses an .xlsx that is not a zip", async () => {
    const ticket = await requestImportUpload(
      org.ownerCtx,
      {
        kind: "residents",
        propertyId,
        fileName: "fake.xlsx",
        contentType: XLSX_TYPE,
        sizeBytes: 12,
      },
      deps,
    );
    const storage = await importStorage();
    await storage.acceptUpload(
      ticket.upload.fields.token!,
      XLSX_TYPE,
      new TextEncoder().encode("not a zip!!"),
    );
    expect(await codeOf(confirmImportUpload(org.ownerCtx, { batchId: ticket.batchId }, deps))).toBe(
      "UPLOAD_MISMATCH",
    );
  });
});
