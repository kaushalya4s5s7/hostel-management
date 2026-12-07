import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { previewCycleRun, setBillingSettings, startCycleRun } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import { archiveProperty } from "@/server/inventory/properties";
import {
  assertBillingInvariants,
  auditCount,
  billDeps,
  billingRowCounts,
  billingSite,
  clockOn,
  codeOf,
  invoicesOf,
  linesOf,
  placeStay,
  runCycle,
  runRow,
} from "../support/billing";
import { database, deps, fieldErrorsOf, pool } from "../support/inventory";

/**
 * Cycles, settings and the preview (billing-03, AC10, AC11): validation of a run's period, the
 * preview that equals the run and writes nothing, quarterly, semester and annual stays at their
 * period starts, the quarterly arrival on 10 Feb, and the cycle start month setting.
 */
afterAll(() => pool.end());

describe("validation of a run (AC10)", () => {
  // AC10
  it("accepts a billing day up to the next period start, past periods included", async () => {
    const site = await billingSite("val-ok", { beds: 1 });
    const clock = clockOn("2027-01-15");
    for (const periodStart of ["2026-06-01", "2027-01-01", "2027-02-01"]) {
      const started = await startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart },
        billDeps(clock),
      );
      expect(started.existing).toBe(false);
    }
  });

  // AC10
  it("refuses a date that is not a billing day, or is after the next period start, as VALIDATION_FAILED", async () => {
    const site = await billingSite("val-bad", { beds: 1, billingDay: 5 });
    const clock = clockOn("2027-01-15");
    const start = (periodStart: string) =>
      startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart },
        billDeps(clock),
      );
    // The property's billing day is 5.
    expect(await fieldErrorsOf(start("2027-01-01"))).toEqual(["periodStart"]);
    expect(await fieldErrorsOf(start("2027-01-06"))).toEqual(["periodStart"]);
    // Today is 15 Jan: the next period start is 5 Feb; 5 Mar hasn't started.
    expect(await codeOf(start("2027-02-05"))).toBe("ok");
    expect(await codeOf(start("2027-03-05"))).toBe("VALIDATION_FAILED");
    // Not a date at all.
    expect(await codeOf(start("2027-02-30"))).toBe("VALIDATION_FAILED");
    expect(await codeOf(start("soon"))).toBe("VALIDATION_FAILED");
    // Preview validates the same way.
    expect(
      await codeOf(
        previewCycleRun(
          site.org.ownerCtx,
          { propertyId: site.propertyId, periodStart: "2027-03-05" },
          billDeps(clock),
        ),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  // AC10: the property's calendar date decides, not UTC.
  it("judges today in the property's time zone", async () => {
    const site = await billingSite("val-tz", { beds: 1 });
    // 31 Dec 2026, 20:00 UTC is already 1 Jan 2027, 01:30 in Asia/Kolkata: 1 Feb is the next
    // period start, so 1 Feb is allowed and 1 Mar is not.
    const clock = clockOn("2027-01-01");
    clock.set("2026-12-31T20:00:00Z");
    const start = (periodStart: string) =>
      startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart },
        billDeps(clock),
      );
    expect(await codeOf(start("2027-02-01"))).toBe("ok");
    expect(await codeOf(start("2027-03-01"))).toBe("VALIDATION_FAILED");
  });

  // AC10
  it("refuses an archived property as INVALID_TRANSITION and a foreign one as NOT_FOUND", async () => {
    const site = await billingSite("val-arch", { beds: 1 });
    const clock = clockOn("2027-01-15");
    await archiveProperty(
      site.org.ownerCtx,
      { propertyId: site.propertyId, reason: "Closing for the test" },
      deps,
    );
    expect(
      await codeOf(
        startCycleRun(
          site.org.ownerCtx,
          { propertyId: site.propertyId, periodStart: "2027-01-01" },
          billDeps(clock),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(
        previewCycleRun(
          site.org.ownerCtx,
          { propertyId: site.propertyId, periodStart: "2027-01-01" },
          billDeps(clock),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    const other = await billingSite("val-other", { beds: 1 });
    expect(
      await codeOf(
        startCycleRun(
          site.org.ownerCtx,
          { propertyId: other.propertyId, periodStart: "2027-01-01" },
          billDeps(clock),
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("the preview (AC10)", () => {
  // AC10
  it("counts and totals what the run then issues, and writes nothing", async () => {
    const site = await billingSite("preview", { beds: 8, lateFeeRupees: 200 });
    // Residents with and without a deposit, one arriving mid-month, one with a discount-free rate 0.
    const stays = [
      { from: "2026-12-01", rate: 900_000, deposit: 1_000_000 },
      { from: "2027-01-12", rate: 900_000, deposit: 500_000 },
      { from: "2027-01-01", rate: 1_050_000, deposit: 0 },
      { from: "2027-01-01", rate: 0, deposit: 0 },
    ];
    for (const [i, stay] of stays.entries()) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[i]!,
        from: stay.from,
        ratePaise: stay.rate,
        depositPaise: stay.deposit,
      });
    }
    const clock = clockOn("2027-01-15");
    const before = await billingRowCounts(site.org);
    const preview = await previewCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock),
    );
    // No rows, no audit, no job.
    expect(await billingRowCounts(site.org)).toEqual(before);
    expect(preview).toMatchObject({
      periodStart: "2027-01-01",
      residentsToInvoice: 3,
      depositInvoices: 2,
      more: false,
    });
    expect(preview.residents).toHaveLength(3);

    const started = await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clock,
    );
    const run = await runRow(site.org, started.runId);
    expect(run.invoices_issued).toBe(preview.residentsToInvoice + preview.depositInvoices);
    expect(Number(run.total_paise)).toBe(preview.totalPaise);
    // Resident by resident too.
    const invoices = await invoicesOf(site.org);
    for (const row of preview.residents) {
      const mine = invoices.filter((i) => i.resident_id === row.residentId);
      expect(Number(mine.find((i) => i.kind === "cycle")!.total_paise)).toBe(row.cyclePaise);
      expect(
        mine.filter((i) => i.kind === "deposit").reduce((s, i) => s + Number(i.total_paise), 0),
      ).toBe(row.depositPaise);
    }
    // A preview after the run has nothing left to issue.
    const after = await previewCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clock),
    );
    expect(after).toMatchObject({
      residentsToInvoice: 0,
      depositInvoices: 0,
      totalPaise: 0,
      residents: [],
    });
    await assertBillingInvariants(site.org);
  });

  // AC10
  it("lists only the first page of residents, and still counts them all", async () => {
    const site = await billingSite("preview-page", { beds: 6 });
    for (let i = 0; i < 5; i += 1) {
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[i]!,
        from: "2027-01-01",
      });
    }
    const preview = await previewCycleRun(
      site.org.ownerCtx,
      { propertyId: site.propertyId, periodStart: "2027-01-01" },
      billDeps(clockOn("2027-01-01"), {
        ...billDeps().limits,
        PAGE_SIZE: 2,
        BILLING_CHUNK_SIZE: 2,
      }),
    );
    expect(preview).toMatchObject({ residentsToInvoice: 5, totalPaise: 4_500_000, more: true });
    expect(preview.residents).toHaveLength(2);
  });
});

describe("the four cycles (AC11)", () => {
  // AC11
  it("bills quarterly, semester and annual stays rate × 3, 6 and 12 at their period starts only", async () => {
    const site = await billingSite("cycles", { beds: 6 });
    const stay = (bed: number, cycle: "quarterly" | "semester" | "annual", rate: number) =>
      placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[bed]!,
        from: "2027-01-01",
        ratePaise: rate,
        cycle,
      });
    const q = await stay(0, "quarterly", 800_000);
    const s = await stay(1, "semester", 500_000);
    const a = await stay(2, "annual", 300_000);
    const run = (period: string) =>
      runCycle(site.org, site.org.ownerCtx, site.propertyId, period, clockOn(period));
    const totals = async () =>
      Object.fromEntries(
        (await invoicesOf(site.org)).map((i) => [
          `${i.resident_id}:${i.period_start}`,
          i.total_paise,
        ]),
      );

    await run("2027-01-01");
    expect(await totals()).toEqual({
      [`${q.residentId}:2027-01-01`]: "2400000",
      [`${s.residentId}:2027-01-01`]: "3000000",
      [`${a.residentId}:2027-01-01`]: "3600000",
    });
    // February and March: nothing, every stay is covered.
    await run("2027-02-01");
    await run("2027-03-01");
    expect(Object.keys(await totals())).toHaveLength(3);
    // April: only the quarterly stay.
    await run("2027-04-01");
    expect(Object.keys(await totals())).toHaveLength(4);
    expect((await totals())[`${q.residentId}:2027-04-01`]).toBe("2400000");
    // July: the semester stay and the next quarter.
    await run("2027-07-01");
    const final = await totals();
    expect(final[`${s.residentId}:2027-07-01`]).toBe("3000000");
    expect(final[`${q.residentId}:2027-07-01`]).toBe("2400000");
    expect(Object.keys(final)).toHaveLength(6);
    await assertBillingInvariants(site.org);
  });

  // AC11
  it("bills a quarterly stay checked in on 10 Feb at the 1 Mar run for 10 Feb to 1 Apr", async () => {
    const site = await billingSite("cycles-feb", { beds: 2 });
    const { residentId } = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[0]!,
      from: "2027-02-10",
      ratePaise: 800_000,
      cycle: "quarterly",
    });
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-03-01",
      clockOn("2027-03-01"),
    );
    const [invoice] = await invoicesOf(site.org, residentId);
    expect(invoice!.total_paise).toBe("1333333");
    const lines = await linesOf(site.org, invoice!.id);
    expect(lines.map((l) => [l.kind, l.amount_paise, l.period_from, l.period_to])).toEqual([
      ["proration", "1333333", "2027-02-10", "2027-04-01"],
    ]);
    expect(lines[0]!.description).toContain("(50 of 90 days)");
  });

  // AC11
  it("moves the periods to a new cycle start month for runs after setBillingSettings, with one audit row", async () => {
    const january = await billingSite("cycles-jan", { beds: 2 });
    const july = await billingSite("cycles-jul", { beds: 2 });
    const stay = (site: typeof january) =>
      placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2027-03-15",
        ratePaise: 300_000,
        cycle: "annual",
      });
    const a = await stay(january);
    const b = await stay(july);

    const clock = clockOn("2027-04-01");
    const change = await setBillingSettings(
      july.org.ownerCtx,
      { propertyId: july.propertyId, cycleStartMonth: 7 },
      billDeps(clock),
    );
    expect(change).toEqual({ propertyId: july.propertyId, cycleStartMonth: 7, changed: true });
    expect(await auditCount(july.org, "billing_settings.updated")).toBe(1);
    const [audit] = (
      await withTenant(
        july.org,
        (tx) =>
          tx.execute<{
            before: unknown;
            after: unknown;
            actor_role: string;
            property_id: string;
            entity_id: string;
          }>(
            sql`select before, after, actor_role, property_id, entity_id from audit_log where action = 'billing_settings.updated'`,
          ),
        database,
      )
    ).rows;
    expect(audit).toMatchObject({
      before: { cycleStartMonth: 1 },
      after: { cycleStartMonth: 7 },
      actor_role: "owner",
      property_id: july.propertyId,
      entity_id: july.propertyId,
    });

    await runCycle(january.org, january.org.ownerCtx, january.propertyId, "2027-04-01", clock);
    await runCycle(july.org, july.org.ownerCtx, july.propertyId, "2027-04-01", clock);
    const [janInvoice] = await invoicesOf(january.org, a.residentId);
    const [julInvoice] = await invoicesOf(july.org, b.residentId);
    const janLine = (await linesOf(january.org, janInvoice!.id))[0]!;
    const julLine = (await linesOf(july.org, julInvoice!.id))[0]!;
    // January start: the calendar year, 15 Mar 2027 to 1 Jan 2028 (292 of 365 days).
    expect([janLine.period_from, janLine.period_to]).toEqual(["2027-03-15", "2028-01-01"]);
    expect(janLine.amount_paise).toBe(String(Math.floor((2 * 3_600_000 * 292 + 365) / (2 * 365))));
    // July start: 1 Jul 2026 to 1 Jul 2027, so 15 Mar to 1 Jul (108 of 365 days).
    expect([julLine.period_from, julLine.period_to]).toEqual(["2027-03-15", "2027-07-01"]);
    expect(julLine.amount_paise).toBe(String(Math.floor((2 * 3_600_000 * 108 + 365) / (2 * 365))));

    // Setting the month already in force changes and audits nothing.
    const same = await setBillingSettings(
      july.org.ownerCtx,
      { propertyId: july.propertyId, cycleStartMonth: 7 },
      billDeps(clock),
    );
    expect(same.changed).toBe(false);
    expect(await auditCount(july.org, "billing_settings.updated")).toBe(1);
    // Back to the default: a change from the stored 7 to 1.
    const back = await setBillingSettings(
      july.org.ownerCtx,
      { propertyId: july.propertyId, cycleStartMonth: 1 },
      billDeps(clock),
    );
    expect(back.changed).toBe(true);
    expect(await auditCount(july.org, "billing_settings.updated")).toBe(2);
  });

  // AC11
  it("refuses a month outside 1 to 12 as VALIDATION_FAILED, and changes nothing", async () => {
    const site = await billingSite("cycles-month", { beds: 1 });
    const before = await billingRowCounts(site.org);
    for (const month of [0, 13, -1, 1.5, Number.NaN]) {
      expect(
        await codeOf(
          setBillingSettings(
            site.org.ownerCtx,
            { propertyId: site.propertyId, cycleStartMonth: month },
            billDeps(),
          ),
        ),
      ).toBe("VALIDATION_FAILED");
    }
    expect(await billingRowCounts(site.org)).toEqual(before);
  });
});
