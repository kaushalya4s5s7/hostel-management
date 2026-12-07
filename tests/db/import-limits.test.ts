import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { commitImport, runDryRun, setImportMapping } from "@/server/imports";
import { runJobs } from "@/server/jobs";
import { newBigOrg, newProperty } from "../support/allocation";
import { appDatabaseUrl } from "../support/database";
import {
  batchRow,
  csv,
  importDeps,
  IMPORT_LIMITS,
  RESIDENT_HEADER,
  residentsOf,
  upload,
  work,
  type Deps,
} from "../support/imports";
import { pool as sharedPool, type Org } from "../support/inventory";

/**
 * Limits (bulk-import-05, AC16; N1): a 20,000-row residents file dry-runs with one lookup query
 * per chunk (counted on the connections the job uses) and commits through the job runner in
 * calls that each stay within their budget.
 */
afterAll(() => sharedPool.end());

const ROWS = 20_000;
const countingPool = new Pool({ connectionString: appDatabaseUrl(), max: 4 });
const statements: string[] = [];
countingPool.on("connect", (client) => {
  const original = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: unknown }).query = (...args: unknown[]) => {
    const first = args[0];
    const text = typeof first === "string" ? first : ((first as { text?: string })?.text ?? "");
    statements.push(text);
    return original(...args);
  };
});
afterAll(() => countingPool.end());

let org: Org;
let propertyId: string;
let deps: Deps;

beforeAll(async () => {
  org = await newBigOrg("imp-limits");
  propertyId = (await newProperty(org, "LIM", 2)).propertyId;
  const base = await importDeps();
  deps = { ...base, database: drizzle({ client: countingPool, schema }) };
});

describe("a 20,000-row file (AC16)", () => {
  // AC16
  it("dry-runs with one lookup per chunk and commits through the runner within its budget", async () => {
    const rows = Array.from({ length: ROWS }, (_, i) => [
      `Bulk Resident ${i}`,
      String(9_000_000_000 + i),
      "",
      "",
      "",
    ]);
    const up = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, rows),
      fileName: "bulk.csv",
    });
    await work(org.orgId, up.jobId, deps, 120_000);
    const parsed = await batchRow(org.orgId, up.batchId);
    expect([parsed.status, parsed.row_count]).toEqual(["parsed", ROWS]);

    await setImportMapping(org.ownerCtx, { batchId: up.batchId, mapping: parsed.mapping! }, deps);
    const dry = await runDryRun(org.ownerCtx, { batchId: up.batchId }, deps);
    statements.length = 0;
    await work(org.orgId, dry.jobId, deps, 240_000);
    const validated = await batchRow(org.orgId, up.batchId);
    expect(validated.status).toBe("validated");
    expect(validated.counts).toMatchObject({ rows: ROWS, valid: ROWS, invalid: 0 });
    const chunks = Math.ceil(ROWS / IMPORT_LIMITS.IMPORT_CHUNK_ROWS);
    // One lookup of existing residents per chunk, and one of earlier rows per chunk.
    const residentLookups = statements.filter(
      (s) => /from "residents"/i.test(s) && /"phone_e164" in/i.test(s),
    );
    const earlierLookups = statements.filter(
      (s) => /from import_rows/i.test(s) && /row_number </i.test(s),
    );
    expect(residentLookups).toHaveLength(chunks);
    expect(earlierLookups).toHaveLength(chunks);

    // The commit: calls of the runner with a small budget, each of which stops in time.
    const started = await commitImport(org.ownerCtx, { batchId: up.batchId }, deps);
    const budgetMs = 5000;
    let calls = 0;
    let slowest = 0;
    for (; calls < 100; calls += 1) {
      const begun = Date.now();
      await runJobs({
        budgetMs,
        only: [started.jobId!],
        orgId: org.orgId,
        database: deps.database,
        limits: deps.limits,
        services: { limits: deps.limits, storage: deps.storage },
      });
      slowest = Math.max(slowest, Date.now() - begun);
      if ((await batchRow(org.orgId, up.batchId)).status === "committed") break;
    }
    const done = await batchRow(org.orgId, up.batchId);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: ROWS, failed: 0 });
    // Each call stopped after the chunk that crossed its budget: 10x margin over one chunk.
    expect(slowest).toBeLessThan(budgetMs + 30_000);
    expect(
      (await residentsOf(org.orgId)).filter((r) => r.full_name.startsWith("Bulk Resident")),
    ).toHaveLength(ROWS);
  }, 600_000);
});
