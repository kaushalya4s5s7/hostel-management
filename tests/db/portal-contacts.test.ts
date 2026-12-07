import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assignBed } from "@/server/allocation";
import { withTenant } from "@/server/db/tenant";
import { getProperty, updatePropertySchema, updateProperty } from "@/server/inventory/properties";
import { ownPropertyContacts } from "@/server/residents/contacts";
import {
  allocDeps,
  auditRows,
  newBigOrg,
  newPortalResident,
  newProperty,
  newResident,
} from "../support/allocation";
import { codeOf, database, deps, newStaff, pool, type Org } from "../support/inventory";

/**
 * Office contacts (resident-portal-02, AC7 [added] A142): staff save them in property settings
 * (audited, validated, `property.manage` only) and the resident's portal reads the contacts of
 * their own property.
 */
afterAll(() => pool.end());

let org: Org;
let p1: Awaited<ReturnType<typeof newProperty>>;
let p2: Awaited<ReturnType<typeof newProperty>>;

beforeAll(async () => {
  org = await newBigOrg("portalcontacts");
  p1 = await newProperty(org, "PC-1", 3);
  p2 = await newProperty(org, "PC-2", 3);
});

const base = (propertyId: string, code: string) => ({
  propertyId,
  name: `Alloc ${code}`,
  code,
  address: "1 Test Road",
  mode: "pg" as const,
});

const contacts = {
  officePhone: "+919812345678",
  officeEmail: "Office@Example.com",
  officeHours: "Mon to Sat, 9 am to 6 pm",
  emergencyPhone: "98123 45679",
};

describe("saving office contacts in property settings (AC7)", () => {
  // AC7
  it("saves, normalises and audits property.updated once with before and after", async () => {
    await updateProperty(org.ownerCtx, { ...base(p1.propertyId, "PC-1"), ...contacts }, deps);
    const detail = await getProperty(org.ownerCtx, { propertyId: p1.propertyId }, deps);
    expect(detail).toMatchObject({
      officePhone: "+919812345678",
      emergencyPhone: "+919812345679",
      officeEmail: "office@example.com",
      officeHours: "Mon to Sat, 9 am to 6 pm",
    });
    const rows = (await auditRows(org, "property.updated")).filter(
      (row) => row.entity_id === p1.propertyId,
    );
    expect(rows).toHaveLength(1);
    // The audit writer redacts phone and email values (N6); the hours show as they changed.
    expect(rows[0]!.before).toMatchObject({
      officePhone: "[redacted]",
      emergencyPhone: "[redacted]",
      officeEmail: "[redacted]",
      officeHours: null,
    });
    expect(rows[0]!.after).toMatchObject({
      officePhone: "[redacted]",
      emergencyPhone: "[redacted]",
      officeEmail: "[redacted]",
      officeHours: "Mon to Sat, 9 am to 6 pm",
    });
    expect(JSON.stringify(rows[0])).not.toContain("9812345678");
  });

  // AC7
  it("leaves contacts untouched when an edit omits them, and clears them when blank", async () => {
    await updateProperty(org.ownerCtx, { ...base(p1.propertyId, "PC-1"), name: "Renamed" }, deps);
    expect(await getProperty(org.ownerCtx, { propertyId: p1.propertyId }, deps)).toMatchObject({
      name: "Renamed",
      officePhone: "+919812345678",
    });
    await updateProperty(
      org.ownerCtx,
      { ...base(p1.propertyId, "PC-1"), officePhone: "  ", officeEmail: "", officeHours: "" },
      deps,
    );
    expect(await getProperty(org.ownerCtx, { propertyId: p1.propertyId }, deps)).toMatchObject({
      officePhone: null,
      officeEmail: null,
      officeHours: null,
      emergencyPhone: "+919812345679",
    });
  });

  // AC7
  it("rejects an invalid phone, email or hours per field and saves nothing", async () => {
    const before = await getProperty(org.ownerCtx, { propertyId: p1.propertyId }, deps);
    const rejected = (input: Record<string, unknown>) => {
      const parsed = updatePropertySchema.safeParse({ ...base(p1.propertyId, "PC-1"), ...input });
      expect(parsed.success).toBe(false);
      return parsed.success ? [] : parsed.error.issues.map((issue) => String(issue.path[0]));
    };
    expect(rejected({ officePhone: "12" })).toEqual(["officePhone"]);
    expect(rejected({ emergencyPhone: "not a phone" })).toEqual(["emergencyPhone"]);
    expect(rejected({ officeEmail: "nope" })).toEqual(["officeEmail"]);
    expect(rejected({ officeHours: "x".repeat(121) })).toEqual(["officeHours"]);
    expect(
      await updateProperty(
        org.ownerCtx,
        { ...base(p1.propertyId, "PC-1"), officePhone: "12" },
        deps,
      ).catch((error: unknown) => (error as Error).name),
    ).toBe("ZodError");
    expect(await getProperty(org.ownerCtx, { propertyId: p1.propertyId }, deps)).toEqual(before);
  });

  // AC7
  it("is for property.manage only: a warden gets FORBIDDEN", async () => {
    const warden = await newStaff(org, "warden");
    expect(
      await codeOf(
        updateProperty(warden.ctx, { ...base(p1.propertyId, "PC-1"), ...contacts }, deps),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("the resident's contacts (AC7)", () => {
  const terms = {
    monthlyRatePaise: 850_000,
    depositPaise: 1_700_000,
    billingCycle: "monthly" as const,
  };

  // AC7
  it("shows the contacts of the resident's property, emergency phone included", async () => {
    await updateProperty(org.ownerCtx, { ...base(p2.propertyId, "PC-2"), ...contacts }, deps);
    const { residentId, ctx } = await newPortalResident(org, "Contacts");
    await withTenant(
      org,
      (tx) =>
        tx.execute(
          sql`update residents set preferred_property_id = ${p2.propertyId} where id = ${residentId}`,
        ),
      database,
    );
    expect(await ownPropertyContacts(ctx, { residentId }, allocDeps())).toEqual({
      propertyName: "Alloc PC-2",
      address: "1 Test Road",
      officePhone: "+919812345678",
      emergencyPhone: "+919812345679",
      officeEmail: "office@example.com",
      officeHours: "Mon to Sat, 9 am to 6 pm",
    });
  });

  // AC7
  it("returns the property with empty contacts when none are set (the page shows the front desk)", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Bare");
    await withTenant(
      org,
      (tx) =>
        tx.execute(
          sql`update residents set preferred_property_id = ${p1.propertyId} where id = ${residentId}`,
        ),
      database,
    );
    await updateProperty(
      org.ownerCtx,
      {
        ...base(p1.propertyId, "PC-1"),
        officePhone: "",
        emergencyPhone: "",
        officeEmail: "",
        officeHours: "",
      },
      deps,
    );
    expect(await ownPropertyContacts(ctx, { residentId }, allocDeps())).toEqual({
      propertyName: "Alloc PC-1",
      address: "1 Test Road",
      officePhone: null,
      emergencyPhone: null,
      officeEmail: null,
      officeHours: null,
    });
  });

  // AC7
  it("is null for a resident with no property at all", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Nowhere");
    expect(await ownPropertyContacts(ctx, { residentId }, allocDeps())).toBeNull();
  });

  // AC7
  it("uses the active stay's property over the preferred property", async () => {
    const { residentId, ctx } = await newPortalResident(org, "Stayer");
    await withTenant(
      org,
      (tx) =>
        tx.execute(
          sql`update residents set preferred_property_id = ${p1.propertyId} where id = ${residentId}`,
        ),
      database,
    );
    await assignBed(
      org.ownerCtx,
      {
        residentId,
        bedId: p2.bedIds[0]!,
        startDate: "2026-12-07",
        ...terms,
        idempotencyKey: randomUUID(),
      },
      allocDeps(),
    );
    expect(await ownPropertyContacts(ctx, { residentId }, allocDeps())).toMatchObject({
      propertyName: "Alloc PC-2",
      officePhone: "+919812345678",
    });
  });

  // AC7
  it("another resident's id is NOT_FOUND", async () => {
    const mine = await newPortalResident(org, "Mine");
    const other = await newResident(org, "Other");
    expect(await codeOf(ownPropertyContacts(mine.ctx, { residentId: other }, allocDeps()))).toBe(
      "NOT_FOUND",
    );
  });
});
