import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { holdBed, transferResident } from "@/server/allocation";
import { withTenant } from "@/server/db/tenant";
import { boardFor } from "@/server/inventory/board";
import { setBedCondition } from "@/server/inventory/conditions";
import { confirmExit, submitNotice } from "@/server/settlement";
import { auditRows, newResident } from "../support/allocation";
import {
  assertBillingInvariants,
  billingSite,
  billDeps,
  clockOn,
  invoicesOf,
  linesOf,
  placeStay,
  runCycle,
  type Site,
} from "../support/billing";
import { noticesOfStay, residentStatus } from "../support/checkout";
import { codeOf, database, fieldErrorsOf, newStaff, pool } from "../support/inventory";

/**
 * Physical exit (checkout-and-settlement-02): AC5 (the stay ends, the notice completes, the bed
 * is Cleaning, the resident checked out, the January days after the exit are credited), AC6 (the
 * last days are invoiced; the next run issues nothing; review-round-1 AC17: a deposit that was
 * never invoiced during the stay is not invoiced at the exit), AC7 (rules) and
 * a cycle run racing an exit for one resident.
 */
afterAll(() => pool.end());

const key = () => randomUUID();
const at = (date: string) => billDeps(clockOn(date));

async function giveNotice(site: Site, stayId: string, on = "2027-01-10") {
  return submitNotice(
    site.org.ownerCtx,
    { stayId, reason: "Told me at the desk", idempotencyKey: key() },
    at(on),
  );
}

type StayRow = {
  status: string;
  period: string;
  exited_by: string | null;
  keys_returned: boolean | null;
  exited_at: string | null;
};
async function stayRow(site: Site, stayId: string): Promise<StayRow> {
  return withTenant(
    site.org,
    async (tx) =>
      (
        await tx.execute<StayRow>(
          sql`select status, period::text as period, exited_by, keys_returned, exited_at::text
                from stays where id = ${stayId}`,
        )
      ).rows[0]!,
    database,
  );
}

async function condition(site: Site, bedId: string): Promise<string> {
  return withTenant(
    site.org,
    async (tx) =>
      (await tx.execute<{ c: string }>(sql`select condition as c from beds where id = ${bedId}`))
        .rows[0]!.c,
    database,
  );
}

describe("confirmExit (AC5)", () => {
  // AC5
  it("ends the stay, completes the notice, checks the resident out, cleans the bed and credits the January days", async () => {
    const site = await billingSite("exit5", { beds: 4 });
    const bedId = site.bedIds[0]!;
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId,
      from: "2027-01-01",
      ratePaise: 900_000,
      depositPaise: 0,
    });
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    await giveNotice(site, stayId);

    const exitKey = key();
    const input = { stayId, keysReturned: true, idempotencyKey: exitKey };
    const done = await confirmExit(site.org.ownerCtx, input, at("2027-01-21"));
    expect(done).toEqual({ stayId, exitDate: "2027-01-21", existing: false });

    const row = await stayRow(site, stayId);
    expect(row).toMatchObject({
      status: "ended",
      period: "[2027-01-01,2027-01-21)",
      exited_by: site.org.ownerId,
      keys_returned: true,
    });
    expect(row.exited_at).not.toBeNull();
    expect((await noticesOfStay(site.org, stayId))[0]).toMatchObject({ status: "completed" });
    expect(await residentStatus(site.org, residentId)).toBe("checked_out");
    expect(await condition(site, bedId)).toBe("cleaning");
    expect(await auditRows(site.org, "stay.exited", stayId)).toHaveLength(1);

    const credit = (await invoicesOf(site.org, residentId)).find((i) => i.kind === "adjustment")!;
    expect(credit).toMatchObject({ adjustment_reason: "stay_credit", total_paise: "-319355" });
    expect(await auditRows(site.org, "invoice.credited", credit.id)).toHaveLength(1);

    // The board shows Cleaning; the bed can't be held until it is marked ready.
    const board = await boardFor(site.org.ownerCtx, { propertyId: site.propertyId }, { database });
    const state = board.blocks
      .flatMap((b) => b.floors.flatMap((f) => f.rooms.flatMap((r) => r.beds)))
      .find((b) => b.id === bedId)?.state;
    expect(state).toBe("cleaning");
    const next = await newResident(site.org);
    const hold = { residentId: next, bedId, startDate: "2027-01-21" };
    expect(await codeOf(holdBed(site.org.ownerCtx, hold, at("2027-01-21")))).toBe(
      "BED_NOT_SELLABLE",
    );
    await setBedCondition(
      site.org.ownerCtx,
      { bedId, condition: "ready", reason: "Cleaned" },
      { database },
    );
    await expect(holdBed(site.org.ownerCtx, hold, at("2027-01-21"))).resolves.toMatchObject({
      bedId,
    });

    // A retry with the same key returns the first result; another key is refused.
    expect(await confirmExit(site.org.ownerCtx, input, at("2027-01-21"))).toEqual({
      stayId,
      exitDate: "2027-01-21",
      existing: true,
    });
    expect(await auditRows(site.org, "stay.exited", stayId)).toHaveLength(1);
    expect(
      await codeOf(
        confirmExit(
          site.org.ownerCtx,
          { stayId, keysReturned: true, idempotencyKey: key() },
          at("2027-01-21"),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    await assertBillingInvariants(site.org);
  });
});

describe("the last days are invoiced (AC6)", () => {
  // AC6, review-round-1 AC17: the stay was never billed, so its deposit was never invoiced; the
  // exit bills the days lived and does not start asking for a deposit on the way out.
  it("issues the January invoice with a proration line and no deposit invoice, then the 1 Feb run issues nothing", async () => {
    const site = await billingSite("exit6a", { beds: 4 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-12",
      ratePaise: 900_000,
      depositPaise: 500_000,
    });
    await giveNotice(site, stayId, "2027-01-15");
    await confirmExit(
      site.org.ownerCtx,
      { stayId, exitDate: "2027-01-25", keysReturned: false, idempotencyKey: key() },
      at("2027-01-25"),
    );

    const invoices = await invoicesOf(site.org, residentId);
    const cycle = invoices.filter((i) => i.kind === "cycle");
    const deposit = invoices.filter((i) => i.kind === "deposit");
    expect(cycle).toHaveLength(1);
    expect(deposit).toHaveLength(0);
    expect(cycle[0]).toMatchObject({ period_start: "2027-01-01", total_paise: "377419" });
    const lines = await linesOf(site.org, cycle[0]!.id);
    expect(lines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to])).toEqual([
      ["proration", "377419", "2027-01-12", "2027-01-25"],
    ]);
    for (const invoice of invoices) {
      expect(await auditRows(site.org, "invoice.issued", invoice.id)).toHaveLength(1);
    }
    await assertBillingInvariants(site.org);

    const before = (await invoicesOf(site.org)).length;
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    expect((await invoicesOf(site.org, residentId)).filter((i) => i.kind === "cycle")).toHaveLength(
      1,
    );
    expect((await invoicesOf(site.org)).length).toBe(before);
    await assertBillingInvariants(site.org);
  });

  // AC6
  it("puts the unbilled days on a February-period invoice when January's already exists", async () => {
    const site = await billingSite("exit6b", { beds: 4 });
    const first = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
      ratePaise: 900_000,
      depositPaise: 0,
    });
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-01"),
    );
    // The owner transfers on the 12th with an effective date of the 10th (back-dated).
    const transferred = await transferResident(
      site.org.ownerCtx,
      {
        stayId: first.stayId,
        toBedId: site.bedIds[1]!,
        effectiveDate: "2027-01-10",
        reason: "Quieter room",
        idempotencyKey: key(),
      },
      { database, clock: clockOn("2027-01-12") },
    );
    await giveNotice(site, transferred.stayId, "2027-01-15");
    await confirmExit(
      site.org.ownerCtx,
      { stayId: transferred.stayId, keysReturned: true, idempotencyKey: key() },
      at("2027-01-25"),
    );

    const cycles = (await invoicesOf(site.org, first.residentId)).filter((i) => i.kind === "cycle");
    expect(cycles.map((i) => i.period_start)).toEqual(["2027-01-01", "2027-02-01"]);
    const february = await linesOf(site.org, cycles[1]!.id);
    expect(february.map((l) => [l.kind, l.period_from, l.period_to])).toEqual([
      ["proration", "2027-01-10", "2027-01-25"],
    ]);

    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-02-01",
      clockOn("2027-02-01"),
    );
    expect(
      (await invoicesOf(site.org, first.residentId)).filter((i) => i.kind === "cycle"),
    ).toHaveLength(2);
    await assertBillingInvariants(site.org);
  });
});

describe("exit rules (AC7)", () => {
  // AC7
  it("needs an active notice and changes nothing without one", async () => {
    const site = await billingSite("exit7a", { beds: 4 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-01",
    });
    expect(
      await codeOf(
        confirmExit(
          site.org.ownerCtx,
          { stayId, keysReturned: true, idempotencyKey: key() },
          at("2027-01-21"),
        ),
      ),
    ).toBe("NOTICE_REQUIRED");
    expect((await stayRow(site, stayId)).status).toBe("active");
    expect(await condition(site, site.bedIds[0]!)).toBe("ready");
    expect(await residentStatus(site.org, residentId)).not.toBe("checked_out");
    expect(await auditRows(site.org, "stay.exited")).toEqual([]);
  });

  // AC7
  it("refuses a future date and a date on or before the start; a warden can't back-date, an admin can", async () => {
    const site = await billingSite("exit7b", { beds: 6 });
    const warden = await newStaff(site.org, "warden");
    const admin = await newStaff(site.org, "admin");
    const make = async (bed: number) => {
      const { stayId } = await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[bed]!,
        from: "2027-01-01",
      });
      await giveNotice(site, stayId);
      return stayId;
    };
    const stayId = await make(0);
    const exit = (ctx: typeof warden.ctx, exitDate: string | undefined) =>
      confirmExit(
        ctx,
        { stayId, ...(exitDate ? { exitDate } : {}), keysReturned: true, idempotencyKey: key() },
        at("2027-01-21"),
      );
    expect(await fieldErrorsOf(exit(warden.ctx, "2027-01-22"))).toEqual(["exitDate"]);
    expect(await fieldErrorsOf(exit(warden.ctx, "2027-01-01"))).toEqual(["exitDate"]);
    expect(await codeOf(exit(warden.ctx, "2027-01-20"))).toBe("BACKDATE_NOT_ALLOWED");
    expect((await stayRow(site, stayId)).status).toBe("active");
    const done = await exit(admin.ctx, "2027-01-20");
    expect(done.exitDate).toBe("2027-01-20");
    // A warden may confirm an exit dated today.
    const second = await make(1);
    await expect(
      confirmExit(
        warden.ctx,
        { stayId: second, keysReturned: true, idempotencyKey: key() },
        at("2027-01-21"),
      ),
    ).resolves.toMatchObject({ exitDate: "2027-01-21" });
  });

  // AC7
  it("keeps a bed under maintenance as it was, allows an exit with no settlement, refuses an accountant", async () => {
    const site = await billingSite("exit7c", { beds: 4 });
    const bedId = site.bedIds[0]!;
    const { stayId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId,
      from: "2027-01-01",
    });
    await giveNotice(site, stayId);
    await setBedCondition(
      site.org.ownerCtx,
      { bedId, condition: "maintenance", reason: "Broken frame" },
      { database },
    );
    const accountant = await newStaff(site.org, "accountant");
    expect(
      await codeOf(
        confirmExit(
          accountant.ctx,
          { stayId, keysReturned: true, idempotencyKey: key() },
          at("2027-01-21"),
        ),
      ),
    ).toBe("FORBIDDEN");
    await confirmExit(
      site.org.ownerCtx,
      { stayId, keysReturned: true, idempotencyKey: key() },
      at("2027-01-21"),
    );
    expect(await condition(site, bedId)).toBe("maintenance");
  });
});

describe("a cycle run and an exit on separate connections", () => {
  // AC6: serialised, no deadlock, no double billing whichever goes first
  it("bill the resident's January days once", async () => {
    const site = await billingSite("exit-race", { beds: 4 });
    const { stayId, residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-01-12",
      ratePaise: 900_000,
      depositPaise: 0,
    });
    await giveNotice(site, stayId, "2027-01-15");
    const settled = await Promise.allSettled([
      runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-25")),
      confirmExit(
        site.org.ownerCtx,
        { stayId, keysReturned: true, idempotencyKey: key() },
        at("2027-01-25"),
      ),
    ]);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
    const invoices = (await invoicesOf(site.org, residentId)).filter((i) => i.status !== "void");
    let net = 0;
    for (const invoice of invoices) {
      for (const line of await linesOf(site.org, invoice.id)) {
        if (line.kind === "rent" || line.kind === "proration") net += Number(line.amount_paise);
      }
    }
    expect(net).toBe(377_419);
    expect(invoices.filter((i) => i.kind === "cycle")).toHaveLength(1);
    await assertBillingInvariants(site.org);
  });
});
