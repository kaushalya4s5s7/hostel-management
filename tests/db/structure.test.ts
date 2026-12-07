import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  archiveProperty,
  createProperty,
  getProperty,
  listProperties,
  updateProperty,
} from "@/server/inventory/properties";
import { listStructure, upsertBlock, upsertFloor } from "@/server/inventory/structure";
import {
  codeOf,
  database,
  deps,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";

/**
 * Blocks, floors and archiving a property against the real database as app_rw
 * (properties-and-inventory-02): AC4 (create, rename, NAME_TAKEN per property) and AC5
 * (archive needs a reason, read-only afterwards, rows kept, no delete path anywhere).
 */
afterAll(() => pool.end());

const base = { name: "Structure House", address: "1 Test Road", mode: "pg" as const };

async function rowCount(orgId: string, table: "properties" | "blocks" | "floors") {
  return withTenant(
    { orgId },
    async (tx) =>
      Number(
        (await tx.execute<{ n: string }>(sql.raw(`select count(*) as n from ${table}`))).rows[0]!.n,
      ),
    database,
  );
}

describe("blocks and floors (AC4)", () => {
  let org: Org;
  let p1: string;
  let p2: string;
  beforeAll(async () => {
    org = await newOrg("structure");
    p1 = (await createProperty(org.ownerCtx, { ...base, code: "ST-1" }, deps)).propertyId;
    p2 = (await createProperty(org.ownerCtx, { ...base, code: "ST-2" }, deps)).propertyId;
  });

  it("creates, renames and lists blocks per property", async () => {
    const { blockId } = await upsertBlock(org.ownerCtx, { propertyId: p1, name: "A" }, deps);
    await upsertBlock(org.ownerCtx, { propertyId: p1, name: "B" }, deps);
    await upsertBlock(org.ownerCtx, { propertyId: p1, blockId, name: "North" }, deps);
    expect(
      (await listStructure(org.ownerCtx, { propertyId: p1 }, deps)).blocks.map((b) => b.name),
    ).toEqual(["B", "North"]);
    expect((await listStructure(org.ownerCtx, { propertyId: p2 }, deps)).blocks).toEqual([]);
  });

  it("creates, changes and lists floors by level", async () => {
    const { floorId } = await upsertFloor(
      org.ownerCtx,
      { propertyId: p1, label: "First", level: 1 },
      deps,
    );
    await upsertFloor(org.ownerCtx, { propertyId: p1, label: "Ground", level: 0 }, deps);
    await upsertFloor(org.ownerCtx, { propertyId: p1, floorId, label: "Floor 1", level: 1 }, deps);
    expect(
      (await listStructure(org.ownerCtx, { propertyId: p1 }, deps)).floors.map((f) => f.label),
    ).toEqual(["Ground", "Floor 1"]);
  });

  it("refuses a duplicate name in the same property, allows it in another", async () => {
    await upsertBlock(org.ownerCtx, { propertyId: p1, name: "Dup" }, deps);
    expect(await codeOf(upsertBlock(org.ownerCtx, { propertyId: p1, name: "Dup" }, deps))).toBe(
      "NAME_TAKEN",
    );
    expect(await codeOf(upsertBlock(org.ownerCtx, { propertyId: p2, name: "Dup" }, deps))).toBe(
      "ok",
    );
    await upsertFloor(org.ownerCtx, { propertyId: p1, label: "Dup", level: 7 }, deps);
    expect(
      await codeOf(upsertFloor(org.ownerCtx, { propertyId: p1, label: "Dup", level: 8 }, deps)),
    ).toBe("NAME_TAKEN");
    // a rename onto an existing name is refused too
    const { blockId } = await upsertBlock(org.ownerCtx, { propertyId: p1, name: "Other" }, deps);
    expect(
      await codeOf(upsertBlock(org.ownerCtx, { propertyId: p1, blockId, name: "Dup" }, deps)),
    ).toBe("NAME_TAKEN");
  });

  it("is for inventory.manage in scope: a warden can't, and P2 is NOT_FOUND outside the scope", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    expect(await codeOf(upsertBlock(warden.ctx, { propertyId: p1, name: "W" }, deps))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(listStructure(warden.ctx, { propertyId: p1 }, deps))).toBe("ok");
    expect(await codeOf(listStructure(warden.ctx, { propertyId: p2 }, deps))).toBe("NOT_FOUND");
    const manager = await newStaff(org, "admin");
    expect(await codeOf(upsertBlock(manager.ctx, { propertyId: p2, name: "Adm" }, deps))).toBe(
      "ok",
    );
  });

  it("a block of another property can't be renamed through this one", async () => {
    const { blockId } = await upsertBlock(org.ownerCtx, { propertyId: p2, name: "Mine2" }, deps);
    expect(
      await codeOf(upsertBlock(org.ownerCtx, { propertyId: p1, blockId, name: "Hijack" }, deps)),
    ).toBe("NOT_FOUND");
  });
});

describe("archiving a property (AC5)", () => {
  let org: Org;
  beforeAll(async () => {
    org = await newOrg("archive");
  });

  it("needs a reason", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "AR-0" }, deps);
    expect(
      await fieldErrorsOf(archiveProperty(org.ownerCtx, { propertyId, reason: "  " }, deps)),
    ).toEqual(["reason"]);
  });

  it("makes the property read-only, hides it by default and keeps all rows", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "AR-1" }, deps);
    await upsertBlock(org.ownerCtx, { propertyId, name: "Kept" }, deps);
    await upsertFloor(org.ownerCtx, { propertyId, label: "Ground", level: 0 }, deps);
    await archiveProperty(org.ownerCtx, { propertyId, reason: "Closed down" }, deps);

    // every inventory write is refused
    expect(await codeOf(upsertBlock(org.ownerCtx, { propertyId, name: "New" }, deps))).toBe(
      "INVALID_TRANSITION",
    );
    expect(
      await codeOf(upsertFloor(org.ownerCtx, { propertyId, label: "Top", level: 3 }, deps)),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(updateProperty(org.ownerCtx, { ...base, code: "AR-1", propertyId }, deps)),
    ).toBe("INVALID_TRANSITION");
    expect(await codeOf(archiveProperty(org.ownerCtx, { propertyId, reason: "Again" }, deps))).toBe(
      "INVALID_TRANSITION",
    );

    // hidden from the default list, shown on request, readable
    const codes = async (includeArchived: boolean) =>
      (await listProperties(org.ownerCtx, { includeArchived }, deps)).properties.map((p) => p.code);
    expect(await codes(false)).not.toContain("AR-1");
    expect(await codes(true)).toContain("AR-1");
    expect((await getProperty(org.ownerCtx, { propertyId }, deps)).status).toBe("archived");

    // rows kept
    const structure = await listStructure(org.ownerCtx, { propertyId }, deps);
    expect(structure.blocks).toHaveLength(1);
    expect(structure.floors).toHaveLength(1);
    expect(await rowCount(org.orgId, "properties")).toBeGreaterThanOrEqual(2);
  });

  it("audits property.archived with the reason, and only property.manage may archive", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "AR-2" }, deps);
    const warden = await newStaff(org, "warden");
    expect(await codeOf(archiveProperty(warden.ctx, { propertyId, reason: "No" }, deps))).toBe(
      "FORBIDDEN",
    );
    await archiveProperty(org.ownerCtx, { propertyId, reason: "Lease ended" }, deps);
    const rows = await withTenant(
      org.ownerCtx,
      async (tx) =>
        (
          await tx.execute<{ reason: string }>(
            sql`select reason from audit_log where action = 'property.archived'
                 and entity_id = ${propertyId}`,
          )
        ).rows,
      database,
    );
    expect(rows).toEqual([{ reason: "Lease ended" }]);
  });
});

describe("no delete path (AC5)", () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [path] : [];
    });
  }

  it("src/ never deletes from properties, rooms or beds", () => {
    const offenders = sources(join(process.cwd(), "src")).filter((file) => {
      const text = readFileSync(file, "utf8");
      return (
        /\.delete\(\s*(schema\.)?(properties|rooms|beds)\b/.test(text) ||
        /delete\s+from\s+"?(properties|rooms|beds)\b/i.test(text)
      );
    });
    expect(offenders).toEqual([]);
  });
});
