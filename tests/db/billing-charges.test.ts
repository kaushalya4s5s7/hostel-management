import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  addStayCharge,
  archiveChargeTemplate,
  endStayCharge,
  upsertChargeTemplate,
} from "@/server/billing";
import { adminDatabaseUrl } from "../support/database";
import {
  addProperty,
  assertBillingInvariants,
  auditCount,
  billDeps,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  ledgerOf,
  linesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { fieldErrorsOf, newStaff, pool } from "../support/inventory";

/**
 * Fees, extras, discounts and concessions (billing-04, AC13, AC14): templates and recurring
 * stay charges with effective dates, billed like rent over the same ranges, following a
 * transfer, the discount cap, the validation codes, idempotent adds, one audit row per write.
 */
afterAll(() => pool.end());

const key = () => randomUUID();
const clock = (date: string) => billDeps(clockOn(date));

async function template(
  site: Site,
  input: { name: string; kind?: "fee" | "extra" | "discount" | "concession"; monthlyPaise: number },
  date = "2027-01-01",
) {
  const { templateId } = await upsertChargeTemplate(
    site.org.ownerCtx,
    { propertyId: site.propertyId, kind: "fee", ...input },
    clock(date),
  );
  return templateId;
}

const FEB_RUN = (site: Site) =>
  runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-02-01", clockOn("2027-02-01"));
const JAN_RUN = (site: Site, date = "2027-01-01") =>
  runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn(date));

describe("charges on a stay (AC13)", () => {
  // AC13
  it("bills a 1,500 fee attached from 1 Feb to a stay billed through January on the 1 Feb run", async () => {
    const site = await billingSite("ch-feb", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    await JAN_RUN(site);
    const templateId = await template(site, { name: "Food plan", monthlyPaise: 150_000 });
    const added = await addStayCharge(
      site.org.ownerCtx,
      { stayId, templateId, effectiveFrom: "2027-02-01", idempotencyKey: key() },
      clock("2027-01-20"),
    );
    expect(added).toMatchObject({ existing: false, billedThrough: "2027-02-01" });
    await FEB_RUN(site);
    const february = (await invoicesOf(site.org, residentId)).find(
      (i) => i.period_start === "2027-02-01",
    )!;
    const lines = await linesOf(site.org, february.id);
    expect(lines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to])).toEqual([
      ["rent", "900000", "2027-02-01", "2027-03-01"],
      ["fee", "150000", "2027-02-01", "2027-03-01"],
    ]);
    expect(lines[1]!.stay_charge_id).toBe(added.stayChargeId);
    expect(lines[1]!.description).toBe("Food plan, 1 Feb 2027 – 28 Feb 2027");
    expect(february.total_paise).toBe("1050000");
    await assertBillingInvariants(site.org);
  });

  // AC13
  it("bills a charge attached from 15 Jan after January was invoiced only from the coverage; January is not charged again", async () => {
    const site = await billingSite("ch-late", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    await JAN_RUN(site);
    const [january] = await invoicesOf(site.org, residentId);
    const januaryLines = await linesOf(site.org, january!.id);
    const added = await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "fee",
        description: "Geyser",
        monthlyPaise: 150_000,
        effectiveFrom: "2027-01-15",
        idempotencyKey: key(),
      },
      clock("2027-01-20"),
    );
    // The form's warning comes from this: the days before 1 Feb are already invoiced.
    expect(added.billedThrough).toBe("2027-02-01");
    await FEB_RUN(site);
    const all = await invoicesOf(site.org, residentId);
    const february = all.find((i) => i.period_start === "2027-02-01")!;
    const lines = await linesOf(site.org, february.id);
    const fee = lines.find((l) => l.kind === "fee")!;
    expect([fee.period_from, fee.period_to, fee.amount_paise]).toEqual([
      "2027-02-01",
      "2027-03-01",
      "150000",
    ]);
    // January's invoice and lines are exactly as issued.
    expect(await linesOf(site.org, january!.id)).toEqual(januaryLines);
    expect(all.find((i) => i.id === january!.id)!.total_paise).toBe(january!.total_paise);
  });

  // AC13
  it("prorates a charge over the same days as the rent for a stay not billed yet (15 Jan: 17 of 31 days, 822.58)", async () => {
    const site = await billingSite("ch-pro", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-15",
    });
    await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "fee",
        description: "Food plan",
        monthlyPaise: 150_000,
        effectiveFrom: "2027-01-15",
        idempotencyKey: key(),
      },
      clock("2027-01-15"),
    );
    await JAN_RUN(site, "2027-01-20");
    const [invoice] = await invoicesOf(site.org, residentId);
    const lines = await linesOf(site.org, invoice!.id);
    expect(lines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to])).toEqual([
      ["proration", "493548", "2027-01-15", "2027-02-01"],
      ["fee", "82258", "2027-01-15", "2027-02-01"],
    ]);
    expect(lines[1]!.description).toContain("(17 of 31 days)");
  });

  // AC13
  it("takes a 1,000 discount from 1 Feb to 1 Mar off February only", async () => {
    const site = await billingSite("ch-disc", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    await JAN_RUN(site);
    await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "discount",
        description: "Festival offer",
        monthlyPaise: 100_000,
        effectiveFrom: "2027-02-01",
        effectiveTo: "2027-03-01",
        idempotencyKey: key(),
      },
      clock("2027-01-25"),
    );
    await FEB_RUN(site);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-03-01",
      clockOn("2027-03-01"),
    );
    const byPeriod = Object.fromEntries(
      await Promise.all(
        (await invoicesOf(site.org, residentId)).map(async (i) => [
          i.period_start,
          (await linesOf(site.org, i.id)).map((l) => [l.kind, l.amount_paise]),
        ]),
      ),
    );
    expect(byPeriod["2027-02-01"]).toEqual([
      ["rent", "900000"],
      ["discount", "-100000"],
    ]);
    expect(byPeriod["2027-03-01"]).toEqual([["rent", "900000"]]);
    await assertBillingInvariants(site.org);
  });

  // AC13
  it("follows a transfer: the charge of the old stay is billed on the new stay too", async () => {
    const site = await billingSite("ch-move", { beds: 3 });
    const old = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
      ratePaise: 900_000,
    });
    const added = await addStayCharge(
      site.org.ownerCtx,
      {
        stayId: old.stayId,
        kind: "fee",
        description: "Food plan",
        monthlyPaise: 150_000,
        effectiveFrom: "2027-01-01",
        idempotencyKey: key(),
      },
      clock("2027-01-01"),
    );
    // The transfer on 16 Jan: the old stay ends, the new one continues it on another bed.
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      await admin.query(
        "update stays set period = '[2027-01-01,2027-01-16)', status = 'ended' where id = $1",
        [old.stayId],
      );
    } finally {
      await admin.end();
    }
    const moved = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[1]!,
      residentId: old.residentId,
      from: "2027-01-16",
      ratePaise: 1_240_000,
      previousStayId: old.stayId,
    });
    await FEB_RUN(site);
    const [invoice] = (await invoicesOf(site.org, old.residentId)).filter(
      (i) => i.kind === "cycle",
    );
    const lines = await linesOf(site.org, invoice!.id);
    const fees = lines.filter((l) => l.kind === "fee");
    // Both stays carry the one charge: 15 days of the old stay and 16 + 31 of the new.
    expect(
      fees.map((l) => [
        l.stay_id === old.stayId ? "old" : "new",
        l.period_from,
        l.period_to,
        l.amount_paise,
      ]),
    ).toEqual([
      ["old", "2027-01-01", "2027-01-16", "72581"],
      ["new", "2027-01-16", "2027-02-01", "77419"],
      ["new", "2027-02-01", "2027-03-01", "150000"],
    ]);
    expect(new Set(fees.map((l) => l.stay_charge_id))).toEqual(new Set([added.stayChargeId]));
    expect(lines.filter((l) => l.stay_id === moved.stayId && l.kind === "rent")).toHaveLength(1);
    await assertBillingInvariants(site.org);
  });

  // AC13
  it("ends a charge: the day it ends on is the first it no longer applies, and it can't end twice", async () => {
    const site = await billingSite("ch-end", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const added = await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "extra",
        description: "Parking",
        monthlyPaise: 50_000,
        effectiveFrom: "2027-01-01",
        idempotencyKey: key(),
      },
      clock("2027-01-01"),
    );
    const end = (effectiveTo: string) =>
      endStayCharge(
        site.org.ownerCtx,
        { stayChargeId: added.stayChargeId, effectiveTo },
        clock("2027-01-10"),
      );
    // Not after its start.
    expect(await fieldErrorsOf(end("2027-01-01"))).toEqual(["effectiveTo"]);
    expect(await codeOf(end("2027-02-01"))).toBe("ok");
    expect(await codeOf(end("2027-03-01"))).toBe("INVALID_TRANSITION");
    await JAN_RUN(site);
    await FEB_RUN(site);
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-03-01",
      clockOn("2027-03-01"),
    );
    const kinds = Object.fromEntries(
      await Promise.all(
        (await invoicesOf(site.org, residentId)).map(async (i) => [
          i.period_start,
          (await linesOf(site.org, i.id)).map((l) => l.kind),
        ]),
      ),
    );
    // Billed for January (it ended on 1 Feb), not for February or March.
    expect(kinds["2027-01-01"]).toEqual(["rent", "extra"]);
    expect(kinds["2027-02-01"]).toEqual(["rent"]);
    expect(kinds["2027-03-01"]).toEqual(["rent"]);
    expect(await auditCount(site.org, "stay_charge.ended")).toBe(1);
  });
});

describe("templates (AC13)", () => {
  // AC13
  it("keeps names unique among active templates of a property, and frees one when archived", async () => {
    const site = await billingSite("tpl-name", { beds: 1 });
    const other = await addProperty(site, "BIL2");
    await template(site, { name: "Food plan", monthlyPaise: 150_000 });
    const dup = upsertChargeTemplate(
      site.org.ownerCtx,
      { propertyId: site.propertyId, name: "  FOOD plan ", kind: "fee", monthlyPaise: 1 },
      clock("2027-01-01"),
    );
    expect(await codeOf(dup)).toBe("NAME_TAKEN");
    // The same name in another property is fine.
    expect(
      await codeOf(
        upsertChargeTemplate(
          site.org.ownerCtx,
          { propertyId: other.propertyId, name: "Food plan", kind: "fee", monthlyPaise: 100 },
          clock("2027-01-01"),
        ),
      ),
    ).toBe("ok");
  });

  // AC13
  it("can't attach or change an archived template, and archiving twice is INVALID_TRANSITION", async () => {
    const site = await billingSite("tpl-arch", { beds: 2 });
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const templateId = await template(site, { name: "Laundry", monthlyPaise: 20_000 });
    // Attached before it was archived: the charge keeps running afterwards.
    const kept = await addStayCharge(
      site.org.ownerCtx,
      { stayId, templateId, effectiveFrom: "2027-01-01", idempotencyKey: key() },
      clock("2027-01-01"),
    );
    await archiveChargeTemplate(site.org.ownerCtx, { templateId }, clock("2027-01-02"));
    expect(
      await codeOf(
        addStayCharge(
          site.org.ownerCtx,
          { stayId, templateId, effectiveFrom: "2027-01-01", idempotencyKey: key() },
          clock("2027-01-02"),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(
        upsertChargeTemplate(
          site.org.ownerCtx,
          { templateId, name: "Laundry 2", kind: "fee", monthlyPaise: 30_000 },
          clock("2027-01-02"),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(archiveChargeTemplate(site.org.ownerCtx, { templateId }, clock("2027-01-02"))),
    ).toBe("INVALID_TRANSITION");
    await JAN_RUN(site);
    const [invoice] = await invoicesOf(site.org);
    expect((await linesOf(site.org, invoice!.id)).map((l) => l.stay_charge_id)).toContain(
      kept.stayChargeId,
    );
    // The name is free again.
    expect(
      await codeOf(
        upsertChargeTemplate(
          site.org.ownerCtx,
          { propertyId: site.propertyId, name: "Laundry", kind: "fee", monthlyPaise: 1 },
          clock("2027-01-02"),
        ),
      ),
    ).toBe("ok");
  });

  // AC13
  it("audits each write once and nothing more", async () => {
    const site = await billingSite("tpl-audit", { beds: 2 });
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const templateId = await template(site, { name: "Audit", monthlyPaise: 100 });
    await upsertChargeTemplate(
      site.org.ownerCtx,
      { templateId, name: "Audit renamed", kind: "extra", monthlyPaise: 200 },
      clock("2027-01-01"),
    );
    await archiveChargeTemplate(site.org.ownerCtx, { templateId }, clock("2027-01-01"));
    const added = await addStayCharge(
      site.org.ownerCtx,
      {
        stayId,
        kind: "fee",
        description: "Own",
        monthlyPaise: 100,
        effectiveFrom: "2027-01-01",
        idempotencyKey: key(),
      },
      clock("2027-01-01"),
    );
    await endStayCharge(
      site.org.ownerCtx,
      { stayChargeId: added.stayChargeId, effectiveTo: "2027-02-01" },
      clock("2027-01-01"),
    );
    expect(await auditCount(site.org, "charge_template.saved")).toBe(2);
    expect(await auditCount(site.org, "charge_template.archived")).toBe(1);
    expect(await auditCount(site.org, "stay_charge.added")).toBe(1);
    expect(await auditCount(site.org, "stay_charge.ended")).toBe(1);
  });
});

describe("validation and retries (AC13)", () => {
  // AC13
  it("refuses an amount of 0 or less, an end not after the start, and a start before the stay as VALIDATION_FAILED", async () => {
    const site = await billingSite("ch-val", { beds: 2 });
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-10",
    });
    const base = { stayId, kind: "fee" as const, description: "Fee", effectiveFrom: "2027-02-01" };
    const add = (extra: Record<string, unknown>) =>
      addStayCharge(
        site.org.ownerCtx,
        { monthlyPaise: 10_000, ...base, ...extra, idempotencyKey: key() } as never,
        clock("2027-02-01"),
      );
    expect(await fieldErrorsOf(add({ monthlyPaise: 0 }))).toEqual(["monthlyPaise"]);
    expect(await fieldErrorsOf(add({ monthlyPaise: -5 }))).toEqual(["monthlyPaise"]);
    expect(await codeOf(add({ monthlyPaise: 1.5 }))).toBe("VALIDATION_FAILED");
    expect(await fieldErrorsOf(add({ effectiveTo: "2027-02-01" }))).toEqual(["effectiveTo"]);
    expect(await fieldErrorsOf(add({ effectiveTo: "2027-01-20" }))).toEqual(["effectiveTo"]);
    expect(await fieldErrorsOf(add({ effectiveFrom: "2027-01-09" }))).toEqual(["effectiveFrom"]);
    expect(await codeOf(add({ effectiveFrom: "2027-01-10" }))).toBe("ok");
    expect(await codeOf(add({ description: "  " }))).toBe("VALIDATION_FAILED");
  });

  // AC13
  it("refuses a charge on a hold, an ended stay or a cancelled stay as INVALID_TRANSITION", async () => {
    const site = await billingSite("ch-state", { beds: 4 });
    const hold = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
      kind: "hold",
    });
    const ended = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[1]!,
      from: "2026-12-01",
      to: "2027-01-15",
    });
    const cancelled = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[2]!,
      from: "2027-01-01",
      status: "cancelled",
    });
    const arrival = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[3]!,
      from: "2027-02-01",
      expected: true,
    });
    const add = (stayId: string) =>
      addStayCharge(
        site.org.ownerCtx,
        {
          stayId,
          kind: "fee",
          description: "Fee",
          monthlyPaise: 100,
          effectiveFrom: "2027-03-01",
          idempotencyKey: key(),
        },
        clock("2027-01-20"),
      );
    for (const stay of [hold, ended, cancelled]) {
      expect([stay.stayId, await codeOf(add(stay.stayId))]).toEqual([
        stay.stayId,
        "INVALID_TRANSITION",
      ]);
    }
    // An expected arrival (not checked in yet) takes charges.
    expect(await codeOf(add(arrival.stayId))).toBe("ok");
  });

  // AC13
  it("returns the first charge for an add retried with the same key, writing and auditing once", async () => {
    const site = await billingSite("ch-key", { beds: 2 });
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const idempotencyKey = key();
    const input = {
      stayId,
      kind: "fee" as const,
      description: "Fee",
      monthlyPaise: 100,
      effectiveFrom: "2027-01-01",
      idempotencyKey,
    };
    const first = await addStayCharge(site.org.ownerCtx, input, clock("2027-01-01"));
    const second = await addStayCharge(site.org.ownerCtx, input, clock("2027-01-01"));
    expect(second).toMatchObject({ stayChargeId: first.stayChargeId, existing: true });
    // Concurrent retries too.
    const racing = await Promise.all(
      Array.from({ length: 4 }, () => addStayCharge(site.org.ownerCtx, input, clock("2027-01-01"))),
    );
    expect(new Set(racing.map((r) => r.stayChargeId))).toEqual(new Set([first.stayChargeId]));
    expect(await auditCount(site.org, "stay_charge.added")).toBe(1);
    // The same key for another stay is refused rather than returning someone else's charge.
    const other = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[1]!,
      from: "2027-01-01",
    });
    expect(
      await codeOf(
        addStayCharge(site.org.ownerCtx, { ...input, stayId: other.stayId }, clock("2027-01-01")),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  // AC13
  it("treats a stay or template of another property or organisation as not found, and a scope miss too", async () => {
    const site = await billingSite("ch-scope", { beds: 2 });
    const annexe = await addProperty(site, "BIL2");
    const here = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    const there = await placeStay(site.org, {
      propertyId: annexe.propertyId,
      bedId: annexe.bedIds[0]!,
      from: "2027-01-01",
    });
    const accountant = await newStaff(site.org, "accountant", [site.propertyId]);
    const add = (stayId: string, ctx = accountant.ctx) =>
      addStayCharge(
        ctx,
        {
          stayId,
          kind: "fee",
          description: "Fee",
          monthlyPaise: 100,
          effectiveFrom: "2027-01-01",
          idempotencyKey: key(),
        },
        clock("2027-01-01"),
      );
    expect(await codeOf(add(here.stayId))).toBe("ok");
    expect(await codeOf(add(there.stayId))).toBe("NOT_FOUND");
    expect(await codeOf(add(randomUUID()))).toBe("NOT_FOUND");
    const foreign = await billingSite("ch-scope2", { beds: 1 });
    const foreignStay = await placeStay(foreign.org, {
      propertyId: foreign.propertyId,
      bedId: foreign.bedIds[0]!,
      from: "2027-01-01",
    });
    expect(await codeOf(add(foreignStay.stayId))).toBe("NOT_FOUND");
    // A template of another property of the same organisation is not found for this stay.
    const templateElsewhere = await template(
      { ...site, propertyId: annexe.propertyId },
      { name: "Elsewhere", monthlyPaise: 100 },
    );
    expect(
      await codeOf(
        addStayCharge(
          site.org.ownerCtx,
          {
            stayId: here.stayId,
            templateId: templateElsewhere,
            effectiveFrom: "2027-01-01",
            idempotencyKey: key(),
          },
          clock("2027-01-01"),
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("the discount cap (AC14)", () => {
  // AC14
  it("caps a concession so rent 9,000 + extra 500 less discounts 6,000 + 4,000 totals 0, and splits the ledger by kind", async () => {
    const site = await billingSite("cap", { beds: 2 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
      ratePaise: 900_000,
    });
    const charge = (
      kind: "extra" | "discount" | "concession",
      description: string,
      monthlyPaise: number,
    ) =>
      addStayCharge(
        site.org.ownerCtx,
        {
          stayId,
          kind,
          description,
          monthlyPaise,
          effectiveFrom: "2027-01-01",
          idempotencyKey: key(),
        },
        clock("2027-01-01"),
      );
    await charge("extra", "Parking", 50_000);
    await charge("discount", "Early bird", 600_000);
    await charge("concession", "Scholarship", 400_000);
    await JAN_RUN(site);
    const [invoice] = await invoicesOf(site.org, residentId);
    const lines = await linesOf(site.org, invoice!.id);
    expect(lines.map((l) => [l.kind, l.amount_paise, l.capped])).toEqual([
      ["rent", "900000", false],
      ["extra", "50000", false],
      ["discount", "-600000", false],
      ["concession", "-350000", true],
    ]);
    // The total is Σ lines, and never negative.
    expect(invoice!.total_paise).toBe("0");
    expect(lines.reduce((sum, l) => sum + Number(l.amount_paise), 0)).toBe(0);
    // revenue_rent = −(rent − discounts − concessions) and revenue_fees = −(extra): by kind.
    const entries = Object.fromEntries(
      (await ledgerOf(site.org, invoice!.id)).map((e) => [e.account, e.amount_paise]),
    );
    expect(entries).toEqual({ revenue_rent: "50000", revenue_fees: "-50000" });
    await assertBillingInvariants(site.org);
  });
});
