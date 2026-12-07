import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { setMemberProperties } from "@/server/identity/members";
import {
  createProperty,
  getProperty,
  listProperties,
  updateProperty,
} from "@/server/inventory/properties";
import {
  codeOf,
  ctxOf,
  database,
  deps,
  fieldErrorsOf,
  newOrg,
  setPlan,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";

/**
 * Properties, policies and staff property scopes against the real database as app_rw
 * (properties-and-inventory-01): AC1 (create, defaults, CODE_TAKEN, validation, edit + audit),
 * AC2 (a warden scoped to P1 never sees P2; setMemberProperties), AC3 (totals are the sums).
 */
afterAll(() => pool.end());

const valid = {
  name: "Lotus House",
  code: "lotus-1",
  address: "12 MG Road, Pune",
  mode: "pg" as const,
};

async function auditRows(orgId: string, action: string) {
  return withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<{
          entity_id: string;
          reason: string | null;
          before: unknown;
          after: unknown;
        }>(
          sql`select entity_id, reason, before, after from audit_log
               where org_id = ${orgId} and action = ${action} order by id`,
        )
      ).rows,
    database,
  );
}

describe("createProperty and updateProperty (AC1)", () => {
  let org: Org;
  beforeAll(async () => {
    org = await newOrg("props");
    await setPlan(org, "business");
  });

  it("creates a property with the default policies and lists it", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, valid, deps);
    const detail = await getProperty(org.ownerCtx, { propertyId }, deps);
    expect(detail).toMatchObject({
      code: "LOTUS-1", // stored in upper case
      timezone: "Asia/Kolkata",
      status: "active",
      noticeDays: 30,
      billingDay: 1,
      graceDays: 5,
      lateFeeRupees: 0,
      holdHours: 48,
      checkoutRetentionDays: 90,
    });
    const list = await listProperties(org.ownerCtx, {}, deps);
    expect(list.properties.map((p) => p.code)).toContain("LOTUS-1");
    expect((await auditRows(org.orgId, "property.created")).map((r) => r.entity_id)).toContain(
      propertyId,
    );
  });

  it("stores the late fee in paise", async () => {
    const { propertyId } = await createProperty(
      org.ownerCtx,
      { ...valid, code: "FEE-1", lateFeeRupees: 150.5 },
      deps,
    );
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ late_fee_paise: string }>(
          sql`select late_fee_paise from properties where id = ${propertyId}`,
        ),
      database,
    );
    expect(Number(rows[0]!.late_fee_paise)).toBe(15050);
  });

  it("refuses a duplicate code in any case with CODE_TAKEN", async () => {
    await createProperty(org.ownerCtx, { ...valid, code: "DUP-1" }, deps);
    expect(await codeOf(createProperty(org.ownerCtx, { ...valid, code: "dup-1" }, deps))).toBe(
      "CODE_TAKEN",
    );
  });

  it("allows the same code in another organisation", async () => {
    const other = await newOrg("props-other");
    expect(await codeOf(createProperty(other.ownerCtx, { ...valid, code: "DUP-1" }, deps))).toBe(
      "ok",
    );
  });

  it("rejects invalid policy values with field errors", async () => {
    expect(
      await fieldErrorsOf(createProperty(org.ownerCtx, { ...valid, billingDay: 29 }, deps)),
    ).toEqual(["billingDay"]);
    expect(
      await fieldErrorsOf(createProperty(org.ownerCtx, { ...valid, lateFeeRupees: -1 }, deps)),
    ).toEqual(["lateFeeRupees"]);
    expect(
      await fieldErrorsOf(createProperty(org.ownerCtx, { ...valid, code: "x" }, deps)),
    ).toEqual(["code"]);
  });

  it("edits the fields, persists them and audits property.updated with before and after", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, { ...valid, code: "EDIT-1" }, deps);
    await updateProperty(
      org.ownerCtx,
      { ...valid, code: "EDIT-1", propertyId, name: "Lotus House II", noticeDays: 45 },
      deps,
    );
    const detail = await getProperty(org.ownerCtx, { propertyId }, deps);
    expect(detail).toMatchObject({ name: "Lotus House II", noticeDays: 45 });
    const rows = (await auditRows(org.orgId, "property.updated")).filter(
      (r) => r.entity_id === propertyId,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.before).toMatchObject({ name: "Lotus House", noticeDays: 30 });
    expect(rows[0]!.after).toMatchObject({ name: "Lotus House II", noticeDays: 45 });
  });

  it("is for property.manage only: a warden may view but not create or edit", async () => {
    const { propertyId } = await createProperty(org.ownerCtx, { ...valid, code: "PERM-1" }, deps);
    const warden = await newStaff(org, "warden");
    expect(await codeOf(createProperty(warden.ctx, { ...valid, code: "PERM-2" }, deps))).toBe(
      "FORBIDDEN",
    );
    expect(
      await codeOf(updateProperty(warden.ctx, { ...valid, code: "PERM-1", propertyId }, deps)),
    ).toBe("FORBIDDEN");
    expect(await codeOf(getProperty(warden.ctx, { propertyId }, deps))).toBe("ok");
  });
});

describe("property scope (AC2)", () => {
  let org: Org;
  let p1: string;
  let p2: string;
  beforeAll(async () => {
    org = await newOrg("scope");
    p1 = (await createProperty(org.ownerCtx, { ...valid, code: "SC-1" }, deps)).propertyId;
    p2 = (await createProperty(org.ownerCtx, { ...valid, code: "SC-2" }, deps)).propertyId;
  });

  it("a warden scoped to P1 lists only P1, and P2 is NOT_FOUND", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    const list = await listProperties(warden.ctx, {}, deps);
    expect(list.properties.map((p) => p.id)).toEqual([p1]);
    expect(await codeOf(getProperty(warden.ctx, { propertyId: p1 }, deps))).toBe("ok");
    expect(await codeOf(getProperty(warden.ctx, { propertyId: p2 }, deps))).toBe("NOT_FOUND");
  });

  it("a staff member scoped to no property sees an empty list, not an error", async () => {
    const nobody = await newStaff(org, "warden", []);
    expect(await listProperties(nobody.ctx, {}, deps)).toEqual({
      properties: [],
      totals: { physicalBeds: 0, sellableBeds: 0 },
    });
  });

  it("another organisation's property is NOT_FOUND, even for an owner", async () => {
    const other = await newOrg("scope-other");
    const foreign = (await createProperty(other.ownerCtx, { ...valid, code: "FOR-1" }, deps))
      .propertyId;
    expect(await codeOf(getProperty(org.ownerCtx, { propertyId: foreign }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(
        updateProperty(org.ownerCtx, { ...valid, code: "FOR-1", propertyId: foreign }, deps),
      ),
    ).toBe("NOT_FOUND");
  });

  it("setMemberProperties changes the scope, audited as membership.scope_changed", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    await setMemberProperties(
      org.ownerCtx,
      { membershipId: warden.membershipId, allProperties: false, propertyIds: [p2] },
      deps,
    );
    const fresh = await ctxOf(warden.userId, org.slug);
    expect(fresh.propertyScope).toEqual([p2]);
    const rows = (await auditRows(org.orgId, "membership.scope_changed")).filter(
      (r) => r.entity_id === warden.membershipId,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.before).toMatchObject({ propertyIds: [p1] });
    expect(rows[0]!.after).toMatchObject({ allProperties: false, propertyIds: [p2] });

    await setMemberProperties(
      org.ownerCtx,
      { membershipId: warden.membershipId, allProperties: true, propertyIds: [] },
      deps,
    );
    expect((await ctxOf(warden.userId, org.slug)).propertyScope).toBe("all");
  });

  it("setMemberProperties needs staff.manage", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    const other = await newStaff(org, "warden", [p1]);
    expect(
      await codeOf(
        setMemberProperties(
          warden.ctx,
          { membershipId: other.membershipId, allProperties: true, propertyIds: [] },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  it("setMemberProperties refuses another organisation's property ids and changes nothing", async () => {
    const other = await newOrg("scope-foreign");
    const foreign = (await createProperty(other.ownerCtx, { ...valid, code: "FOR-2" }, deps))
      .propertyId;
    const warden = await newStaff(org, "warden", [p1]);
    expect(
      await codeOf(
        setMemberProperties(
          org.ownerCtx,
          { membershipId: warden.membershipId, allProperties: false, propertyIds: [p2, foreign] },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect((await ctxOf(warden.userId, org.slug)).propertyScope).toEqual([p1]);
  });

  it("a scope row can't point at another organisation's property (composite foreign key)", async () => {
    const other = await newOrg("scope-fk");
    const foreign = (await createProperty(other.ownerCtx, { ...valid, code: "FOR-3" }, deps))
      .propertyId;
    const warden = await newStaff(org, "warden", []);
    const attempt = withTenant(
      { orgId: org.orgId },
      (tx) =>
        tx
          .insert(schema.membershipProperties)
          .values({ orgId: org.orgId, membershipId: warden.membershipId, propertyId: foreign }),
      database,
    );
    await expect(attempt).rejects.toThrow();
  });

  it("owners and admins always hold every property", async () => {
    const admin = await newStaff(org, "admin");
    expect(
      await codeOf(
        setMemberProperties(
          org.ownerCtx,
          { membershipId: admin.membershipId, allProperties: false, propertyIds: [p1] },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    expect((await ctxOf(admin.userId, org.slug)).propertyScope).toBe("all");
  });
});

describe("portfolio totals (AC3)", () => {
  it("equal the sums of the rows (no beds yet: zeros)", async () => {
    const org = await newOrg("totals");
    for (const code of ["TOT-1", "TOT-2", "TOT-3"]) {
      await createProperty(org.ownerCtx, { ...valid, code }, deps);
    }
    const list = await listProperties(org.ownerCtx, {}, deps);
    expect(list.properties).toHaveLength(3);
    expect(list.totals.physicalBeds).toBe(list.properties.reduce((n, p) => n + p.physicalBeds, 0));
    expect(list.totals.sellableBeds).toBe(list.properties.reduce((n, p) => n + p.sellableBeds, 0));
  });
});
