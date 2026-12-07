import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { EXPORT_REGISTRY } from "@/server/export/registry";
import { purgeOrganisation } from "@/server/platform";
import { newBigOrg, newProperty } from "../support/allocation";
import { adminDatabaseUrl } from "../support/database";
import {
  batchRow,
  csv,
  importDeps,
  importStorage,
  RESIDENT_HEADER,
  rowsOf,
  upload,
  validatedBatch,
  type Deps,
} from "../support/imports";
import { database, next, pool, setSubscription, type Org } from "../support/inventory";

/**
 * The import tables in the organisation export and in purge (bulk-import-05, AC15; ADR-024):
 * batch metadata and row outcomes are exported, storage keys and raw values are not; purge
 * anonymises the raw values and deletes the files still stored.
 */
afterAll(() => pool.end());

let org: Org;
let propertyId: string;
let deps: Deps;
const platformAdmin = {
  userId: "platform-import-purge",
  sessionId: "s",
  name: "Operator",
  email: "operator@platform.example",
  roles: ["platform_admin" as const],
};

beforeAll(async () => {
  deps = await importDeps();
  org = await newBigOrg("imp-purge");
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  propertyId = (await newProperty(org, "IMPPG", 2)).propertyId;
});

describe("registry entries (AC15)", () => {
  // AC15
  it("exports batch metadata and row outcomes, and omits keys and raw values with reasons", () => {
    const batches = EXPORT_REGISTRY.find((e) => e.table === "import_batches")!;
    const rows = EXPORT_REGISTRY.find((e) => e.table === "import_rows")!;
    expect(batches.columns).toEqual(
      expect.arrayContaining([
        "kind",
        "property_id",
        "file_name",
        "file_sha256",
        "status",
        "counts",
        "source",
        "note",
      ]),
    );
    expect(Object.keys(batches.omit)).toEqual(expect.arrayContaining(["storage_key"]));
    expect(rows.columns).toEqual(expect.arrayContaining(["outcome", "errors", "target_id"]));
    expect(Object.keys(rows.omit).sort()).toEqual(["data", "norm"]);
    for (const reason of [...Object.values(batches.omit), ...Object.values(rows.omit)]) {
      expect(reason.length).toBeGreaterThan(10);
    }
    expect(rows.purge).toMatchObject({ kind: "anonymise", set: { data: "{}", norm: null } });
  });
});

describe("purge (AC15)", () => {
  // AC15
  it("deletes the batch files still stored and anonymises raw values, file names and notes", async () => {
    const storage = await importStorage();
    // A validated batch keeps its file; a committed one has already deleted it.
    const waiting = await upload(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, [["Purge Waiting", String(9_300_000_000 + next()), "", "", ""]]),
      fileName: "waiting-secret.csv",
    });
    const key = (await batchRow(org.orgId, waiting.batchId)).storage_key!;
    expect((await storage.readHead(key, 4)).exists).toBe(true);
    const validated = await validatedBatch(org.ownerCtx, deps, {
      kind: "residents",
      propertyId,
      bytes: csv(RESIDENT_HEADER, [["Purge Raw", "123", "", "", ""]]),
    });
    expect(JSON.stringify(await rowsOf(org.orgId, validated))).toContain("Purge Raw");

    // Close the organisation, with its retention window over.
    await setSubscription(org, { status: "closed" });
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    await admin.query(
      "update subscriptions set purge_after = now() - interval '1 day' where org_id = $1",
      [org.orgId],
    );
    const slug = (
      await admin.query<{ slug: string }>("select slug from organizations where id = $1", [
        org.orgId,
      ])
    ).rows[0]!.slug;
    await admin.end();
    await purgeOrganisation(
      platformAdmin,
      { orgId: org.orgId, confirmSlug: slug },
      { database, clock: fakeClock(new Date(Date.now() + 86_400_000).toISOString()), storage },
    );

    expect((await storage.readHead(key, 4)).exists).toBe(false);
    expect((await batchRow(org.orgId, waiting.batchId)).storage_key).toBeNull();
    const stored = JSON.stringify(await rowsOf(org.orgId, validated));
    expect(stored).not.toContain("Purge Raw");
    const check = new Client({ connectionString: adminDatabaseUrl() });
    await check.connect();
    const { rows } = await check.query<{ file_name: string }>(
      "select distinct file_name from import_batches where org_id = $1",
      [org.orgId],
    );
    await check.end();
    expect(rows).toEqual([{ file_name: "Deleted file" }]);
  });
});
