import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commitImport } from "@/server/imports";
import { COMMIT_JOB, failBatchOfDeadJob, handleImportCommit } from "@/server/imports/commit";
import { registerJob } from "@/server/jobs/registry";
import { newBigOrg, newProperty } from "../support/allocation";
import { adminDatabaseUrl } from "../support/database";
import {
  batchRow,
  csv,
  importDeps,
  residentsOf,
  rowsOf,
  RESIDENT_HEADER,
  validatedBatch,
  work,
  auditRows,
  type Deps,
} from "../support/imports";
import { ctxOf, next, pool, setSubscription, type Org } from "../support/inventory";

/**
 * A commit job meets a read-only organisation (bulk-import-05, AC13): it stops `failed` with
 * ORG_READ_ONLY, and committing again after renewal finishes it without duplicates.
 */
afterAll(() => pool.end());

let org: Org;
let propertyId: string;
let deps: Deps;

beforeAll(async () => {
  deps = await importDeps({ IMPORT_CHUNK_ROWS: 2 });
  org = await newBigOrg("imp-ro");
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  propertyId = (await newProperty(org, "ROJOB", 2)).propertyId;
});

describe("a commit when the organisation turns read-only (AC13)", () => {
  // AC13
  it("stops failed with ORG_READ_ONLY, and resumes after renewal without duplicates", async () => {
    const phones = [1, 2, 3].map(() => String(9_400_000_000 + next()));
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(
        RESIDENT_HEADER,
        phones.map((p, i) => [`Lapse Job ${i}`, p, "", "", ""]),
      ),
    });
    const started = await commitImport(org.ownerCtx, { batchId: id }, deps);
    // The plan lapses before the job's first chunk.
    await setSubscription(org, { status: "read_only" });
    await work(org.orgId, started.jobId, deps);
    const stopped = await batchRow(org.orgId, id);
    expect([stopped.status, stopped.last_error]).toEqual(["failed", "ORG_READ_ONLY"]);
    expect(
      (await residentsOf(org.orgId)).filter((r) => r.full_name.startsWith("Lapse Job")),
    ).toHaveLength(0);
    expect((await auditRows(org.orgId, "import_batch.failed")).map((r) => r.entity_id)).toContain(
      id,
    );

    // Committing again while read-only is refused; after renewal it finishes.
    const lapsed = await ctxOf(org.ownerId, org.slug);
    await expect(commitImport(lapsed, { batchId: id }, deps)).rejects.toMatchObject({
      code: "ORG_READ_ONLY",
    });
    await setSubscription(org, { status: "active", currentPeriodEnd: null });
    const renewed = await ctxOf(org.ownerId, org.slug);
    const again = await commitImport(renewed, { batchId: id }, deps);
    await work(org.orgId, again.jobId, deps);
    const done = await batchRow(org.orgId, id);
    expect(done.status).toBe("committed");
    expect(done.counts).toMatchObject({ created: 3, failed: 0 });
    expect(
      (await residentsOf(org.orgId)).filter((r) => r.full_name.startsWith("Lapse Job")),
    ).toHaveLength(3);
    expect(new Set((await rowsOf(org.orgId, id)).map((r) => r.target_id)).size).toBe(3);
  });

  // AC13
  it("resumes a half-done commit: rows already created are skipped", async () => {
    const phones = [1, 2, 3, 4].map(() => String(9_400_000_000 + next()));
    const id = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(
        RESIDENT_HEADER,
        phones.map((p, i) => [`Half Job ${i}`, p, "", "", ""]),
      ),
    });
    const started = await commitImport(org.ownerCtx, { batchId: id }, deps);
    // The organisation lapses after the first chunk (two rows) has committed.
    let calls = 0;
    registerJob(
      COMMIT_JOB,
      async (tx, job, context) => {
        calls += 1;
        if (calls === 2) {
          // Committed rows only, from outside the job's tenant transaction (R69).
          const admin = new Client({ connectionString: adminDatabaseUrl() });
          await admin.connect();
          await admin.query("update subscriptions set status = 'read_only' where org_id = $1", [
            org.orgId,
          ]);
          await admin.end();
        }
        return handleImportCommit(tx, job, context);
      },
      { onDead: failBatchOfDeadJob },
    );
    try {
      await work(org.orgId, started.jobId, deps);
    } finally {
      registerJob(COMMIT_JOB, handleImportCommit, { onDead: failBatchOfDeadJob });
    }
    const stopped = await batchRow(org.orgId, id);
    expect([stopped.status, stopped.last_error]).toEqual(["failed", "ORG_READ_ONLY"]);
    expect(
      (await residentsOf(org.orgId)).filter((r) => r.full_name.startsWith("Half Job")),
    ).toHaveLength(2);

    await setSubscription(org, { status: "active", currentPeriodEnd: null });
    const renewed = await ctxOf(org.ownerId, org.slug);
    const again = await commitImport(renewed, { batchId: id }, deps);
    await work(org.orgId, again.jobId, deps);
    expect((await batchRow(org.orgId, id)).status).toBe("committed");
    expect(
      (await residentsOf(org.orgId)).filter((r) => r.full_name.startsWith("Half Job")),
    ).toHaveLength(4);
  });
});
