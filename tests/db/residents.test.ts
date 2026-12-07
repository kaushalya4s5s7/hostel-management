import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { createProperty } from "@/server/inventory/properties";
import {
  createResident,
  getResident,
  listResidents,
  updateResident,
} from "@/server/residents/residents";
import {
  codeOf,
  database,
  deps as inventoryDeps,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  type Org,
} from "../support/inventory";

/**
 * Resident profiles against the real database as app_rw (residents-01): AC1 (create, list,
 * detail with timeline, validation, only the last 4 of an ID kept) and AC2 (property scope,
 * maintenance, accountant read-only, another organisation).
 */
afterAll(() => pool.end());

const deps = { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } };

const valid = { fullName: "Asha Rao", phone: "98765 43210" };
const property = (code: string) => ({
  name: `Prop ${code}`,
  code,
  address: "1 Road",
  mode: "pg" as const,
});

describe("createResident, listResidents, getResident (AC1)", () => {
  let org: Org;
  beforeAll(async () => {
    org = await newOrg("res1");
  });

  it("creates a resident, lists it and shows the timeline entry", async () => {
    const { residentId } = await createResident(
      org.ownerCtx,
      { ...valid, email: "  Asha@Example.COM ", idDocType: "passport", idNumber: "ab 123456 78" },
      deps,
    );
    const list = await listResidents(org.ownerCtx, { q: "asha" }, deps);
    expect(list.residents.map((r) => r.id)).toContain(residentId);
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    expect(detail).toMatchObject({
      fullName: "Asha Rao",
      phone: "+919876543210",
      email: "asha@example.com",
      status: "prospect",
      onboardingStatus: "not_invited",
      verificationStatus: "pending",
      idDocLast4: "5678",
    });
    expect(detail.timeline.map((t) => t.action)).toEqual(["resident.created"]);
  });

  it("never stores more than the last 4 of the ID, in the table or the audit row", async () => {
    const { residentId } = await createResident(
      org.ownerCtx,
      { fullName: "Ravi K", phone: "9123456780", idDocType: "pan", idNumber: "ABCDE1234F" },
      deps,
    );
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ id_doc_last4: string; audit: string }>(
          sql`select r.id_doc_last4,
                     (select coalesce(string_agg(a.after::text || a.before::text, ' '), '')
                        from audit_log a where a.entity_id = r.id::text) as audit
                from residents r where r.id = ${residentId}`,
        ),
      database,
    );
    expect(rows[0]!.id_doc_last4).toBe("234F");
    expect(rows[0]!.audit).not.toContain("ABCDE1234F");
    expect(rows[0]!.audit).not.toContain("1234F");
  });

  it("rejects an invalid phone and email with field errors", async () => {
    expect(
      await fieldErrorsOf(
        createResident(org.ownerCtx, { ...valid, phone: "12345", email: "not-an-email" }, deps),
      ),
    ).toEqual(["phone", "email"]);
  });

  it("updates a resident and writes an audit row with before and after", async () => {
    const { residentId } = await createResident(
      org.ownerCtx,
      { fullName: "Meera N", phone: "9000000001", idDocType: "voter_id", idNumber: "XYZ9876" },
      deps,
    );
    await updateResident(
      org.ownerCtx,
      { residentId, fullName: "Meera Nair", phone: "9000000001", idDocType: "voter_id" },
      deps,
    );
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    expect(detail.fullName).toBe("Meera Nair");
    // A blank ID number keeps the stored last 4.
    expect(detail.idDocLast4).toBe("9876");
    expect(detail.timeline.map((t) => t.action)).toEqual(["resident.updated", "resident.created"]);
    expect(detail.timeline[0]!.changed).toContain("fullName");
  });
});

describe("scope, roles and isolation (AC2)", () => {
  let org: Org;
  let p1: string;
  let p2: string;
  let r1: string;
  let r2: string;
  let rAny: string;
  beforeAll(async () => {
    org = await newOrg("res2");
    p1 = (await createProperty(org.ownerCtx, property("RP1"), inventoryDeps)).propertyId;
    p2 = (await createProperty(org.ownerCtx, property("RP2"), inventoryDeps)).propertyId;
    r1 = (
      await createResident(
        org.ownerCtx,
        { fullName: "One", phone: "9111111111", preferredPropertyId: p1 },
        deps,
      )
    ).residentId;
    r2 = (
      await createResident(
        org.ownerCtx,
        { fullName: "Two", phone: "9222222222", preferredPropertyId: p2 },
        deps,
      )
    ).residentId;
    rAny = (await createResident(org.ownerCtx, { fullName: "Any", phone: "9333333333" }, deps))
      .residentId;
  });

  it("a warden scoped to P1 sees P1 and organisation-wide residents, not P2's", async () => {
    const warden = await newStaff(org, "warden", [p1]);
    const ids = (await listResidents(warden.ctx, {}, deps)).residents.map((r) => r.id);
    expect(ids).toContain(r1);
    expect(ids).toContain(rAny);
    expect(ids).not.toContain(r2);
    expect(await codeOf(getResident(warden.ctx, { residentId: r2 }, deps))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        updateResident(warden.ctx, { residentId: r2, fullName: "X", phone: "9222222222" }, deps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        createResident(
          warden.ctx,
          { fullName: "Y", phone: "9444444444", preferredPropertyId: p2 },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        createResident(
          warden.ctx,
          { fullName: "Z", phone: "9555555555", preferredPropertyId: p1 },
          deps,
        ),
      ),
    ).toBe("ok");
  });

  it("a warden scoped to nothing sees only organisation-wide residents", async () => {
    const warden = await newStaff(org, "warden", []);
    const ids = (await listResidents(warden.ctx, {}, deps)).residents.map((r) => r.id);
    expect(ids).toContain(rAny);
    expect(ids).not.toContain(r1);
  });

  it("maintenance has no access; an accountant can view but not edit", async () => {
    const maintenance = await newStaff(org, "maintenance");
    expect(await codeOf(listResidents(maintenance.ctx, {}, deps))).toBe("FORBIDDEN");
    expect(await codeOf(getResident(maintenance.ctx, { residentId: r1 }, deps))).toBe("FORBIDDEN");
    expect(await codeOf(createResident(maintenance.ctx, valid, deps))).toBe("FORBIDDEN");

    const accountant = await newStaff(org, "accountant");
    expect(await codeOf(listResidents(accountant.ctx, {}, deps))).toBe("ok");
    expect(await codeOf(getResident(accountant.ctx, { residentId: r1 }, deps))).toBe("ok");
    expect(await codeOf(createResident(accountant.ctx, valid, deps))).toBe("FORBIDDEN");
    expect(
      await codeOf(
        updateResident(
          accountant.ctx,
          { residentId: r1, fullName: "Q", phone: "9111111111" },
          deps,
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  it("another organisation's owner gets NOT_FOUND and changes nothing", async () => {
    const other = await newOrg("res2-other");
    expect(await codeOf(getResident(other.ownerCtx, { residentId: r1 }, deps))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        updateResident(
          other.ownerCtx,
          { residentId: r1, fullName: "Hacked", phone: "9111111111" },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(createResident(other.ownerCtx, { ...valid, preferredPropertyId: p1 }, deps)),
    ).toBe("NOT_FOUND");
    expect((await listResidents(other.ownerCtx, {}, deps)).total).toBe(0);
    expect((await getResident(org.ownerCtx, { residentId: r1 }, deps)).fullName).toBe("One");
  });
});
