import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "@/server/errors";
import { PossibleDuplicateError } from "@/server/residents/duplicates";
import { createResident, getResident, listResidents } from "@/server/residents/residents";
import { codeOf, database, newOrg, pool, type Org } from "../support/inventory";

/**
 * Duplicate review within the organisation (residents-02, AC3): the same phone, the same
 * email, or the same name with the same ID last 4 → POSSIBLE_DUPLICATE with only this
 * organisation's candidates; "create anyway" goes through and is audited; an identical
 * resident in another organisation never matches.
 */
afterAll(() => pool.end());

const deps = { database, limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } };

async function candidatesOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PossibleDuplicateError);
  expect((error as AppError).code).toBe("POSSIBLE_DUPLICATE");
  return (error as PossibleDuplicateError).candidates;
}

describe("possible duplicates (AC3)", () => {
  let org: Org;
  let first: string;
  beforeAll(async () => {
    org = await newOrg("dup");
    first = (
      await createResident(
        org.ownerCtx,
        {
          fullName: "Kavya Menon",
          phone: "98450 11111",
          email: "kavya@example.com",
          idDocType: "pan",
          idNumber: "ABCDE1234F",
        },
        deps,
      )
    ).residentId;
  });

  it("matches the same phone, in any written form", async () => {
    const found = await candidatesOf(
      createResident(org.ownerCtx, { fullName: "Someone Else", phone: "+91 9845011111" }, deps),
    );
    expect(found.map((c) => c.id)).toEqual([first]);
    // The candidate shows a masked phone, never the number.
    expect(found[0]!.maskedPhone).not.toContain("9845011111");
    expect(found[0]).toMatchObject({ fullName: "Kavya Menon", status: "prospect" });
  });

  it("matches the same email", async () => {
    const found = await candidatesOf(
      createResident(
        org.ownerCtx,
        { fullName: "Another", phone: "9000000002", email: "KAVYA@example.com" },
        deps,
      ),
    );
    expect(found.map((c) => c.id)).toEqual([first]);
  });

  it("matches the same normalised name with the same ID last 4, not the name alone", async () => {
    const found = await candidatesOf(
      createResident(
        org.ownerCtx,
        {
          fullName: "  KÁVYA   menon ",
          phone: "9000000003",
          idDocType: "pan",
          idNumber: "ZZZZZ1234F",
        },
        deps,
      ),
    );
    expect(found.map((c) => c.id)).toEqual([first]);
    // Same name, different ID: a different person.
    expect(
      await codeOf(
        createResident(
          org.ownerCtx,
          {
            fullName: "Kavya Menon",
            phone: "9000000004",
            idDocType: "pan",
            idNumber: "ABCDE9999X",
          },
          deps,
        ),
      ),
    ).toBe("ok");
  });

  it("creates anyway with confirmDuplicate and audits the decision", async () => {
    const { residentId } = await createResident(
      org.ownerCtx,
      { fullName: "Twin Phone", phone: "9845011111", confirmDuplicate: true },
      deps,
    );
    const detail = await getResident(org.ownerCtx, { residentId }, deps);
    // The creation's one audit row says it went ahead past the warning.
    expect(detail.timeline.map((t) => t.action)).toEqual(["resident.duplicate_confirmed"]);
    expect((await listResidents(org.ownerCtx, { q: "9845011111" }, deps)).total).toBeGreaterThan(1);
  });

  it("never matches or reveals another organisation's residents", async () => {
    const other = await newOrg("dup-other");
    // Identical in every compared field, in the other organisation: created without a prompt.
    const { residentId } = await createResident(
      other.ownerCtx,
      {
        fullName: "Kavya Menon",
        phone: "98450 11111",
        email: "kavya@example.com",
        idDocType: "pan",
        idNumber: "ABCDE1234F",
      },
      deps,
    );
    expect(residentId).not.toBe(first);
    // And the candidates of this organisation's next duplicate never include the other's.
    const found = await candidatesOf(
      createResident(org.ownerCtx, { fullName: "Probe", phone: "9845011111" }, deps),
    );
    expect(found.map((c) => c.id)).not.toContain(residentId);
  });
});
