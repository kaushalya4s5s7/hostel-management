import { Client } from "pg";
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { cancelImport, commitImport, importReport, setRowResolutions } from "@/server/imports";
import { COMMIT_JOB, handleImportCommit } from "@/server/imports/commit";
import { residentsKind } from "@/server/imports/residents-kind";
import { runJobs } from "@/server/jobs";
import { registerJob } from "@/server/jobs/registry";
import { createResident } from "@/server/residents/residents";
import { newBigOrg, newProperty } from "../support/allocation";
import { adminDatabaseUrl } from "../support/database";
import {
  auditRows,
  batchRow,
  committedBatch,
  csv,
  importDeps,
  residentsOf,
  rowsOf,
  upload,
  validatedBatch,
  work,
  type Deps,
} from "../support/imports";
import { codeOf, database, next, pool, type Org } from "../support/inventory";

/**
 * Bulk import review, idempotency and the report (bulk-import-02): AC5 (the same file twice,
 * double commits, a chunk that throws), AC6 (chunks, a row that fails at commit is isolated, the
 * report) and AC7 (possible duplicates, decided per row).
 */
afterAll(() => pool.end());

const phone = () => String(9_800_000_000 + next());
const HEADER = ["Full name", "Phone", "ID type", "ID number"];

let org: Org;
let propertyId: string;
let deps: Deps;

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-review");
  propertyId = (await newProperty(org, "REVIEW", 2)).propertyId;
});

afterEach(() => vi.restoreAllMocks());

async function createExisting(name: string, number: string, extra: Record<string, string> = {}) {
  await createResident(
    org.ownerCtx,
    { fullName: name, phone: number, ...extra },
    { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
  );
}

describe("idempotent batches (AC5)", () => {
  // AC5
  it("returns the first batch for the same bytes, cancels the new one, and allows another kind or a cancelled file", async () => {
    const bytes = csv(["Full name", "Phone"], [["Same File", phone()]]);
    const first = await upload(org.ownerCtx, deps, { kind: "residents", propertyId, bytes });
    const second = await upload(org.ownerCtx, deps, { kind: "residents", propertyId, bytes });
    expect(second.existing).toBe(true);
    expect(second.batchId).toBe(first.batchId);
    expect(second.jobId).toBeNull();
    expect((await batchRow(org.orgId, second.requestedBatchId)).status).toBe("cancelled");
    expect((await batchRow(org.orgId, second.requestedBatchId)).storage_key).toBeNull();

    // The same bytes as another kind make a new batch.
    const other = await upload(org.ownerCtx, deps, { kind: "inventory", propertyId, bytes });
    expect(other.existing).toBe(false);
    expect(other.batchId).not.toBe(first.batchId);

    // After the first batch was cancelled, the same file makes a new batch.
    await cancelImport(org.ownerCtx, { batchId: first.batchId }, deps);
    expect((await batchRow(org.orgId, first.batchId)).status).toBe("cancelled");
    const again = await upload(org.ownerCtx, deps, { kind: "residents", propertyId, bytes });
    expect(again.existing).toBe(false);
    expect(again.batchId).not.toBe(first.batchId);
    expect(
      (await auditRows(org.orgId, "import_batch.cancelled")).map((r) => r.entity_id),
    ).toContain(first.batchId);
  });

  // AC5
  it("refuses to cancel a batch that is committing or committed", async () => {
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(["Full name", "Phone"], [["No Cancel", phone()]]),
    });
    const started = await commitImport(org.ownerCtx, { batchId: id }, deps);
    expect(await codeOf(cancelImport(org.ownerCtx, { batchId: id }, deps))).toBe(
      "INVALID_TRANSITION",
    );
    await work(org.orgId, started.jobId, deps);
    expect(await codeOf(cancelImport(org.ownerCtx, { batchId: id }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC5
  it("rolls a chunk that throws back whole, and the retried job creates each record once", async () => {
    const limits = { IMPORT_CHUNK_ROWS: 2 };
    const small = await importDeps(limits);
    const phones = [phone(), phone(), phone()];
    const id = await validatedBatch(org.ownerCtx, small, {
      kind: "residents",
      propertyId,
      bytes: csv(
        ["Full name", "Phone"],
        phones.map((p, i) => [`Retry ${i}`, p]),
      ),
    });
    const real = residentsKind.commitRow;
    let calls = 0;
    vi.spyOn(residentsKind, "commitRow").mockImplementation(async (cc, row) => {
      calls += 1;
      if (calls === 2) throw new Error("disk full");
      return real(cc, row);
    });
    const started = await commitImport(org.ownerCtx, { batchId: id }, small);
    const runOptions = {
      budgetMs: 60_000,
      only: [started.jobId!],
      orgId: org.orgId,
      database,
      limits: small.limits,
      services: { limits: small.limits, storage: small.storage },
    };
    await runJobs({ ...runOptions, clock: fakeClock(new Date().toISOString()) });
    // The first chunk (rows 1 and 2) threw on its second row: nothing of it stays.
    const phonesNow = (await residentsOf(org.orgId)).map((r) => r.phone_e164);
    expect(phonesNow.filter((p) => phones.some((x) => p.endsWith(x)))).toEqual([]);
    expect((await batchRow(org.orgId, id)).status).toBe("committing");

    // The retry (an hour later, after the backoff) finishes the batch.
    const later = fakeClock(new Date(Date.now() + 3_600_000).toISOString());
    await runJobs({ ...runOptions, clock: later });
    const done = await batchRow(org.orgId, id);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 3, failed: 0 });
    const created = (await residentsOf(org.orgId)).filter((r) =>
      phones.some((x) => r.phone_e164.endsWith(x)),
    );
    expect(created).toHaveLength(3);
    const targets = (await rowsOf(org.orgId, id)).map((r) => r.target_id);
    expect(new Set(targets).size).toBe(3);

    // Another call after `committed` creates nothing.
    await runJobs({ ...runOptions, clock: later });
    expect(
      (await residentsOf(org.orgId)).filter((r) => phones.some((x) => r.phone_e164.endsWith(x))),
    ).toHaveLength(3);
  });
});

describe("chunks, isolation and the report (AC6)", () => {
  // AC6
  it("commits 5 valid rows in 3 chunks of 2, with the progress visible after each", async () => {
    const small = await importDeps({ IMPORT_CHUNK_ROWS: 2 });
    const id = await validatedBatch(org.ownerCtx, small, {
      kind: "residents",
      propertyId,
      bytes: csv(
        ["Full name", "Phone"],
        [1, 2, 3, 4, 5].map((n) => [`Chunk ${n}`, phone()]),
      ),
    });
    const seen: number[] = [];
    registerJob(COMMIT_JOB, async (tx, job, context) => {
      // The committed progress at the start of each chunk (what a reader sees).
      const admin = new Client({ connectionString: adminDatabaseUrl() });
      await admin.connect();
      const { rows } = await admin.query<{ cursor_row: number }>(
        "select cursor_row from import_batches where id = $1",
        [id],
      );
      await admin.end();
      seen.push(rows[0]!.cursor_row);
      return handleImportCommit(tx, job, context);
    });
    try {
      await committedBatch(org.ownerCtx, small, id);
    } finally {
      registerJob(COMMIT_JOB, handleImportCommit, {
        onDead: (await import("@/server/imports/commit")).failBatchOfDeadJob,
      });
    }
    // Rows are rows 2 to 6 of the sheet: the cursor after chunk 1 is row 3, after chunk 2 row 5.
    expect(seen).toEqual([0, 3, 5]);
    expect((await batchRow(org.orgId, id)).counts).toMatchObject({ created: 5 });
  });

  // AC6
  it("isolates a row that fails at commit: a resident created since the dry run", async () => {
    const small = await importDeps({ IMPORT_CHUNK_ROWS: 2 });
    const taken = phone();
    const id = await validatedBatch(org.ownerCtx, small, {
      kind: "residents",
      propertyId,
      bytes: csv(
        ["Full name", "Phone"],
        [
          ["Isolate One", phone()],
          ["Isolate Two", taken],
          ["Isolate Three", phone()],
        ],
      ),
    });
    // Another request creates the same person between the dry run and the commit.
    await createExisting("Someone Else", taken);
    const done = await committedBatch(org.ownerCtx, small, id);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 2, failed: 1, failedAtCommit: 1 });
    const rows = await rowsOf(org.orgId, id);
    expect(rows.map((r) => r.outcome)).toEqual(["valid", "invalid", "valid"]);
    expect(rows[1]!.errors[0]!.code).toBe("POSSIBLE_DUPLICATE");
    expect(rows[0]!.target_id).not.toBeNull();
    expect(rows[2]!.target_id).not.toBeNull();
  });

  // AC6
  it("writes a report of every row, with a formula-leading cell prefixed", async () => {
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(
        ["Full name", "Phone"],
        [
          ["=cmd|' /C calc'!A0", phone()],
          ["+plus", phone()],
          ["-minus", phone()],
          ["@at", phone()],
          ["Bad Phone", "12"],
        ],
      ),
    });
    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.status).toBe("committed");
    const report = await importReport(org.ownerCtx, { batchId: id }, deps);
    const text = new TextDecoder().decode(report.bytes);
    const lines = text.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe("Row,Outcome,Decision,Record id,Error codes,Errors,Full name,Phone");
    expect(lines[1]).toContain("'=cmd|' /C calc'!A0");
    expect(lines[2]).toContain(",'+plus,");
    expect(lines[3]).toContain(",'-minus,");
    expect(lines[4]).toContain(",'@at,");
    expect(lines[5]).toContain("INVALID_FORMAT");
    const rows = await rowsOf(org.orgId, id);
    expect(lines[1]).toContain(rows[0]!.target_id!);
    expect(lines.slice(1, 5).every((line) => line.includes(",valid,"))).toBe(true);
  });
});

describe("possible duplicates (AC7)", () => {
  // AC7
  it("flags duplicates with their candidates, never from another organisation, and applies the decisions", async () => {
    const other = await newBigOrg("imp-review-other");
    const sharedPhone = phone();
    const existingPhone = phone();
    await createExisting("Existing Person", existingPhone);
    await createExisting("Same Name", phone(), { idDocType: "passport", idNumber: "AB1234" });
    // The same phone in organisation B is not a duplicate and is never shown.
    await createResident(
      other.ownerCtx,
      { fullName: "Foreign Resident", phone: sharedPhone },
      { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } },
    );
    const pair = phone();
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(HEADER, [
        ["Row Phone Match", existingPhone, "", ""],
        ["Same Name", phone(), "passport", "ZZ1234"],
        ["Pair First", pair, "", ""],
        ["Pair Second", pair, "", ""],
        ["Fresh Person", sharedPhone, "", ""],
      ]),
    });
    const rows = await rowsOf(org.orgId, id);
    expect(rows.map((r) => r.outcome)).toEqual([
      "duplicate",
      "duplicate",
      "valid",
      "duplicate",
      "valid",
    ]);
    expect(rows[0]!.errors[0]!.candidates![0]!.maskedPhone).toContain("•");
    expect(rows[0]!.errors[0]!.candidates![0]!.maskedPhone).not.toContain(existingPhone);
    expect(rows[1]!.errors[0]!.candidates).toHaveLength(1);
    expect(rows[3]!.errors[0]!.earlierRow).toBe(rows[2]!.row_number);
    expect(JSON.stringify(rows)).not.toContain("Foreign Resident");
    expect(rows.filter((r) => r.outcome === "duplicate").map((r) => r.resolution)).toEqual([
      "skip",
      "skip",
      "skip",
    ]);
    expect((await batchRow(org.orgId, id)).counts).toMatchObject({ duplicate: 3, valid: 2 });

    // A resolution on a row that is not a duplicate is refused.
    expect(
      await codeOf(
        setRowResolutions(
          org.ownerCtx,
          { batchId: id, resolutions: [{ rowNumber: rows[2]!.row_number, resolution: "create" }] },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");

    // Create the phone match anyway; the other two stay skipped (the default).
    await setRowResolutions(
      org.ownerCtx,
      { batchId: id, resolutions: [{ rowNumber: rows[0]!.row_number, resolution: "create" }] },
      deps,
    );
    expect((await auditRows(org.orgId, "import_batch.reviewed")).length).toBeGreaterThan(0);
    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.counts).toMatchObject({ created: 3, skipped: 2 });
    const names = (await residentsOf(org.orgId)).map((r) => r.full_name);
    expect(names).toContain("Row Phone Match");
    expect(names).toContain("Pair First");
    expect(names).toContain("Fresh Person");
    expect(names).not.toContain("Pair Second");
    const confirmed = (await auditRows(org.orgId, "resident.duplicate_confirmed")).filter(
      (row) => row.after?.importBatchId === id,
    );
    expect(confirmed).toHaveLength(1);
    expect((confirmed[0]!.after!.candidateIds as string[]).length).toBe(1);
  });

  // AC7
  it("resolves every duplicate with { all: skip } and only a validated batch takes decisions", async () => {
    const number = phone();
    await createExisting("All Skip Existing", number);
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(HEADER, [
        ["All Skip A", number, "", ""],
        ["All Skip B", number, "", ""],
      ]),
    });
    await setRowResolutions(
      org.ownerCtx,
      {
        batchId: id,
        resolutions: (await rowsOf(org.orgId, id)).map((r) => ({
          rowNumber: r.row_number,
          resolution: "create" as const,
        })),
      },
      deps,
    );
    await setRowResolutions(org.ownerCtx, { batchId: id, all: "skip" }, deps);
    expect((await rowsOf(org.orgId, id)).map((r) => r.resolution)).toEqual(["skip", "skip"]);
    const done = await committedBatch(org.ownerCtx, deps, id);
    expect(done.counts).toMatchObject({ created: 0, skipped: 2 });

    // Not validated any more: INVALID_TRANSITION.
    expect(await codeOf(setRowResolutions(org.ownerCtx, { batchId: id, all: "skip" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
  });
});
