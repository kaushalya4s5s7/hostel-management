import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { runDryRun, setImportMapping } from "@/server/imports";
import { newBigOrg, newProperty } from "../support/allocation";
import {
  batchRow,
  csv,
  importDeps,
  RESIDENT_HEADER,
  upload,
  work,
  type Deps,
} from "../support/imports";
import { database, next, pool, type Org } from "../support/inventory";

/**
 * Audit of the import (bulk-import-05, AC14): confirm, parse and the dry run write no audit row;
 * mapping writes exactly one (`import_batch.mapped`). The cases of every `import_batch.*` action
 * and the server-action sweep live in `isolation-and-audit.test.ts`.
 */
afterAll(() => pool.end());

let org: Org;
let propertyId: string;
let deps: Deps;

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-audit");
  propertyId = (await newProperty(org, "IMPAU", 2)).propertyId;
});

const auditCount = (action?: string) =>
  withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from audit_log where ${action ?? null}::text is null or action = ${action ?? null}`,
        )
      ).rows[0]!.n,
    database,
  );

describe("audit (AC14)", () => {
  // AC14
  it("writes no audit row for confirm, parse and the dry run, and one for the mapping", async () => {
    const afterRequest = await (async () => {
      const up = await upload(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: csv(RESIDENT_HEADER, [["Audit Person", String(9_100_100_000 + next()), "", "", ""]]),
      });
      // `upload` requested (one `import_batch.created` row), confirmed and enqueued the parse.
      return { up, count: await auditCount() };
    })();
    const { up } = afterRequest;
    await work(org.orgId, up.jobId, deps);
    expect(await auditCount()).toBe(afterRequest.count);
    expect((await batchRow(org.orgId, up.batchId)).status).toBe("parsed");

    const before = await auditCount();
    await setImportMapping(
      org.ownerCtx,
      { batchId: up.batchId, mapping: (await batchRow(org.orgId, up.batchId)).mapping! },
      deps,
    );
    expect(await auditCount()).toBe(before + 1);
    expect(await auditCount("import_batch.mapped")).toBeGreaterThan(0);

    const mapped = await auditCount();
    const dry = await runDryRun(org.ownerCtx, { batchId: up.batchId }, deps);
    await work(org.orgId, dry.jobId, deps);
    expect(await auditCount()).toBe(mapped);
    expect((await batchRow(org.orgId, up.batchId)).status).toBe("validated");
  });
});
