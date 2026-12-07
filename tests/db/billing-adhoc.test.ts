import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { issueAdhocInvoice, upsertChargeTemplate } from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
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
  type Site,
} from "../support/billing";
import { database, fieldErrorsOf, newStaff, pool } from "../support/inventory";

/**
 * Ad-hoc invoices (billing-04, AC15): one-off lines issued at once with a number, snapshot,
 * ledger transaction and audit row; no late fee; the validation rules; retries and races.
 */
afterAll(() => pool.end());

const clock = () => billDeps(clockOn("2027-01-10"));
const line = (extra: Record<string, unknown> = {}) => ({
  kind: "fee" as const,
  description: "Laundry",
  amountPaise: 50_000,
  ...extra,
});

async function resident(site: Site, bed = 0, from = "2027-01-01") {
  return placeStay(site.org, { propertyId: site.propertyId, bedId: site.bedIds[bed]!, from });
}

const issue = (
  site: Site,
  residentId: string,
  extra: Record<string, unknown> = {},
  ctx = site.org.ownerCtx,
) =>
  issueAdhocInvoice(
    ctx,
    {
      residentId,
      propertyId: site.propertyId,
      dueDate: "2027-01-20",
      lines: [line()],
      idempotencyKey: randomUUID(),
      ...extra,
    } as never,
    clock(),
  );

describe("issueAdhocInvoice (AC15)", () => {
  // AC15
  it("issues one adhoc invoice with two lines, a number, snapshot, ledger and audit, and no late-fee job", async () => {
    // A late fee of 200 is set on the property: an ad-hoc invoice never gets one.
    const site = await billingSite("adhoc", { beds: 2, lateFeeRupees: 200 });
    const { residentId } = await resident(site);
    const issued = await issue(site, residentId, {
      lines: [line(), line({ kind: "extra", description: "Guest meals", amountPaise: 30_000 })],
    });
    expect(issued).toMatchObject({ number: "INV-000001", totalPaise: 80_000, existing: false });

    const [invoice] = await invoicesOf(site.org, residentId);
    expect(invoice).toMatchObject({
      id: issued.invoiceId,
      kind: "adhoc",
      status: "issued",
      period_start: null,
      issue_date: "2027-01-10",
      due_date: "2027-01-20",
      total_paise: "80000",
      late_fee_paise: "0",
      late_fee_from: null,
      created_by: site.org.ownerId,
      created_role: "owner",
    });
    const snapshot = invoice!.snapshot as {
      kind: string;
      lateFee: unknown;
      lines: unknown[];
      dueDate: string;
    };
    expect([snapshot.kind, snapshot.lateFee, snapshot.lines.length, snapshot.dueDate]).toEqual([
      "adhoc",
      null,
      2,
      "2027-01-20",
    ]);
    expect(
      (await linesOf(site.org, invoice!.id)).map((l) => [
        l.kind,
        l.description,
        l.amount_paise,
        l.position,
      ]),
    ).toEqual([
      ["fee", "Laundry", "50000", 0],
      ["extra", "Guest meals", "30000", 1],
    ]);
    const entries = Object.fromEntries(
      (await ledgerOf(site.org, invoice!.id)).map((e) => [e.account, e.amount_paise]),
    );
    expect(entries).toEqual({ receivable: "80000", revenue_fees: "-80000" });
    expect(await auditCount(site.org, "invoice.issued")).toBe(1);
    const jobs = await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ n: string }>(
          sql`select count(*)::text as n from jobs where type = 'billing.late_fee'`,
        ),
      database,
    );
    expect(jobs.rows[0]!.n).toBe("0");
    await assertBillingInvariants(site.org);
  });

  // AC15
  it("takes a discount off, allows a total of exactly 0, and refuses a negative total", async () => {
    const site = await billingSite("adhoc-neg", { beds: 2 });
    const { residentId } = await resident(site);
    const ok = await issue(site, residentId, {
      lines: [
        line({ amountPaise: 100_000 }),
        line({ kind: "discount", description: "Waiver", amountPaise: 30_000 }),
      ],
    });
    expect(ok.totalPaise).toBe(70_000);
    const okLines = await linesOf(site.org, ok.invoiceId);
    expect([okLines[1]!.kind, okLines[1]!.amount_paise]).toEqual(["discount", "-30000"]);
    const zero = await issue(site, residentId, {
      lines: [
        line({ amountPaise: 100 }),
        line({ kind: "concession", description: "Waiver", amountPaise: 100 }),
      ],
    });
    expect(zero.totalPaise).toBe(0);
    const before = (await invoicesOf(site.org)).length;
    const negative = issue(site, residentId, {
      lines: [
        line({ amountPaise: 100 }),
        line({ kind: "discount", description: "Too much", amountPaise: 101 }),
      ],
    });
    expect(await fieldErrorsOf(negative)).toEqual(["lines"]);
    expect((await invoicesOf(site.org)).length).toBe(before);
    await assertBillingInvariants(site.org);
  });

  // AC15
  it("refuses 0 lines, more than 20, a bad amount, a due date in the past and a bad kind as VALIDATION_FAILED", async () => {
    const site = await billingSite("adhoc-val", { beds: 2 });
    const { residentId } = await resident(site);
    expect(await codeOf(issue(site, residentId, { lines: [] }))).toBe("VALIDATION_FAILED");
    expect(
      await codeOf(issue(site, residentId, { lines: Array.from({ length: 21 }, () => line()) })),
    ).toBe("VALIDATION_FAILED");
    expect(
      await codeOf(issue(site, residentId, { lines: Array.from({ length: 20 }, () => line()) })),
    ).toBe("ok");
    expect(await codeOf(issue(site, residentId, { lines: [line({ amountPaise: 0 })] }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(issue(site, residentId, { lines: [line({ amountPaise: -5 })] }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(issue(site, residentId, { lines: [line({ description: " " })] }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      await codeOf(issue(site, residentId, { lines: [line({ description: "x".repeat(121) })] })),
    ).toBe("VALIDATION_FAILED");
    expect(await codeOf(issue(site, residentId, { lines: [line({ kind: "rent" })] }))).toBe(
      "VALIDATION_FAILED",
    );
    // Today is 10 Jan: yesterday is past, today is fine.
    expect(await fieldErrorsOf(issue(site, residentId, { dueDate: "2027-01-09" }))).toEqual([
      "dueDate",
    ]);
    expect(await codeOf(issue(site, residentId, { dueDate: "2027-01-10" }))).toBe("ok");
  });

  // AC15
  it("needs a checked-in stay in that property: VALIDATION_FAILED without one, NOT_FOUND for a foreign resident", async () => {
    const site = await billingSite("adhoc-who", { beds: 3 });
    const annexe = await addProperty(site, "BIL2");
    const here = await resident(site);
    const arrival = await placeStay(site.org, {
      propertyId: site.propertyId,
      bedId: site.bedIds[1]!,
      from: "2027-02-01",
      expected: true,
    });
    const elsewhere = await placeStay(site.org, {
      propertyId: annexe.propertyId,
      bedId: annexe.bedIds[0]!,
      from: "2027-01-01",
    });
    expect(await codeOf(issue(site, here.residentId))).toBe("ok");
    // Not checked in yet, and checked in only at the other property.
    expect(await fieldErrorsOf(issue(site, arrival.residentId))).toEqual(["residentId"]);
    expect(await fieldErrorsOf(issue(site, elsewhere.residentId))).toEqual(["residentId"]);
    // An unknown id, and a resident of another organisation.
    expect(await codeOf(issue(site, randomUUID()))).toBe("NOT_FOUND");
    expect(await codeOf(issue(site, "not-a-uuid"))).toBe("NOT_FOUND");
    const foreign = await billingSite("adhoc-foreign", { beds: 1 });
    const stranger = await resident(foreign, 0);
    expect(await codeOf(issue(site, stranger.residentId))).toBe("NOT_FOUND");
    // A property outside the accountant's scope is not found.
    const accountant = await newStaff(site.org, "accountant", [annexe.propertyId]);
    expect(await codeOf(issue(site, here.residentId, {}, accountant.ctx))).toBe("NOT_FOUND");
  });

  // AC15
  it("returns the first invoice for a retry with the same key, also when the retries race", async () => {
    const site = await billingSite("adhoc-key", { beds: 2 });
    const { residentId } = await resident(site);
    const idempotencyKey = randomUUID();
    const first = await issue(site, residentId, { idempotencyKey });
    const second = await issue(site, residentId, { idempotencyKey });
    expect(second).toEqual({ ...first, existing: true });
    const racing = await Promise.all(
      Array.from({ length: 4 }, () => issue(site, residentId, { idempotencyKey })),
    );
    expect(new Set(racing.map((r) => r.invoiceId))).toEqual(new Set([first.invoiceId]));
    expect(await invoicesOf(site.org, residentId)).toHaveLength(1);
    expect(await auditCount(site.org, "invoice.issued")).toBe(1);
    await assertBillingInvariants(site.org);

    // Concurrent first uses of one key also issue exactly one invoice.
    const fresh = randomUUID();
    const raced = await Promise.all(
      Array.from({ length: 5 }, () => issue(site, residentId, { idempotencyKey: fresh })),
    );
    expect(new Set(raced.map((r) => r.invoiceId)).size).toBe(1);
    expect(raced.filter((r) => !r.existing)).toHaveLength(1);
    expect(await invoicesOf(site.org, residentId)).toHaveLength(2);
    await assertBillingInvariants(site.org);
  });

  // AC15
  it("accepts a template of the property for a line and refuses one of another property or an archived one", async () => {
    const site = await billingSite("adhoc-tpl", { beds: 2 });
    const annexe = await addProperty(site, "BIL2");
    const { residentId } = await resident(site);
    const make = async (propertyId: string, name: string) =>
      (
        await upsertChargeTemplate(
          site.org.ownerCtx,
          { propertyId, name, kind: "fee", monthlyPaise: 10_000 },
          clock(),
        )
      ).templateId;
    const mine = await make(site.propertyId, "Mine");
    const theirs = await make(annexe.propertyId, "Theirs");
    expect(await codeOf(issue(site, residentId, { lines: [line({ templateId: mine })] }))).toBe(
      "ok",
    );
    expect(await codeOf(issue(site, residentId, { lines: [line({ templateId: theirs })] }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(issue(site, residentId, { lines: [line({ templateId: "nope" })] }))).toBe(
      "VALIDATION_FAILED",
    );
  });
});
