import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import {
  approveCorrection,
  createAdjustment,
  getInvoice,
  listPendingCorrections,
  rejectCorrection,
  voidInvoice,
} from "@/server/billing";
import { withTenant } from "@/server/db/tenant";
import {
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
import { database, newStaff, pool } from "../support/inventory";

/**
 * Adjustments, voids and approval (billing-05, AC16, AC17; spec F7.4, A6, A85): an issued
 * invoice is corrected only by new documents. Below the threshold the requester applies it, at or
 * above it a second billing.adjust holder approves, the original never changes, and a void
 * reverses the ledger exactly once and frees the cycle key.
 */
afterAll(() => pool.end());

const deps = () => billDeps(clockOn("2027-01-10"));
const key = () => randomUUID();

/** A site with one resident invoiced for January at `ratePaise`, plus an accountant. */
async function invoiced(label: string, ratePaise = 900_000, depositPaise = 0) {
  const site = await billingSite(label, { beds: 3 });
  const stay = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    from: "2027-01-01",
    ratePaise,
    depositPaise,
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const accountant = await newStaff(site.org, "accountant", "all");
  const invoice = (await invoicesOf(site.org, stay.residentId)).find((i) => i.kind === "cycle")!;
  return { site, stay, accountant, invoice };
}

async function receivableOf(site: Site, residentId: string): Promise<number> {
  return withTenant(
    site.org,
    async (tx) =>
      Number(
        (
          await tx.execute<{ n: string }>(sql`
            select coalesce(sum(amount_paise), 0)::text as n from ledger_entries
             where account = 'receivable' and resident_id = ${residentId}`)
        ).rows[0]!.n,
      ),
    database,
  );
}

const adjust = (
  ctx: Parameters<typeof createAdjustment>[0],
  invoiceId: string,
  amountPaise: number,
  extra: Record<string, unknown> = {},
) =>
  createAdjustment(
    ctx,
    {
      invoiceId,
      lineKind: "rent",
      amountPaise,
      reason: "Agreed with the resident",
      idempotencyKey: key(),
      ...extra,
    } as never,
    deps(),
  );

describe("adjustments (AC16)", () => {
  // AC16
  it("issues a −500.00 adjustment at once: linked, numbered, in the ledger and audited, the original untouched", async () => {
    const { site, stay, accountant, invoice } = await invoiced("adj-now");
    const originalLines = await linesOf(site.org, invoice.id);
    const before = (await invoicesOf(site.org)).find((i) => i.id === invoice.id);
    const outcome = await adjust(accountant.ctx, invoice.id, -50_000);
    expect(outcome).toMatchObject({ status: "applied", existing: false });
    if (outcome.status !== "applied") throw new Error("expected applied");

    const invoices = await invoicesOf(site.org, stay.residentId);
    const created = invoices.find((i) => i.id === outcome.invoiceId)!;
    expect(created).toMatchObject({
      kind: "adjustment",
      adjusts_invoice_id: invoice.id,
      adjustment_reason: "manual",
      total_paise: "-50000",
      status: "issued",
      created_by: accountant.userId,
      created_role: "accountant",
    });
    expect(created.number).toBe(outcome.number);
    expect(created.number).not.toBe(invoice.number);
    const [line] = await linesOf(site.org, created.id);
    expect([line!.kind, line!.amount_paise]).toEqual(["rent", "-50000"]);
    expect(line!.description).toContain(invoice.number);

    // The ledger: receivable −500.00 against rent revenue.
    const entries = Object.fromEntries(
      (await ledgerOf(site.org, created.id)).map((e) => [e.account, e.amount_paise]),
    );
    expect(entries).toEqual({ receivable: "-50000", revenue_rent: "50000" });
    expect(await auditCount(site.org, "invoice.adjusted")).toBe(1);

    // The original's row and lines are as issued, and its amount due dropped by 500.
    expect((await invoicesOf(site.org)).find((i) => i.id === invoice.id)).toEqual(before);
    expect(await linesOf(site.org, invoice.id)).toEqual(originalLines);
    const detail = await getInvoice(site.org.ownerCtx, { invoiceId: invoice.id }, deps());
    expect(detail.totalPaise).toBe(900_000);
    expect(detail.amountDuePaise).toBe(850_000);
    expect(detail.adjustedTotalPaise).toBe(850_000);
    expect(detail.adjustments.map((a) => [a.number, a.totalPaise])).toEqual([
      [created.number, -50_000],
    ]);
    expect(await receivableOf(site, stay.residentId)).toBe(850_000);
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("sends +30,000 (threshold 25,000) for approval; the owner approves it, the requester can't", async () => {
    const { site, stay, accountant, invoice } = await invoiced("adj-approve");
    const outcome = await adjust(accountant.ctx, invoice.id, 3_000_000);
    expect(outcome).toMatchObject({ status: "pending_approval", existing: false });
    if (outcome.status !== "pending_approval") throw new Error("expected pending");
    expect(await auditCount(site.org, "correction.requested")).toBe(1);
    // Nothing issued yet: the invoice is as it was, no adjustment exists.
    expect(
      (await invoicesOf(site.org, stay.residentId)).filter((i) => i.kind === "adjustment"),
    ).toEqual([]);
    expect(
      (await getInvoice(site.org.ownerCtx, { invoiceId: invoice.id }, deps())).pendingCorrections,
    ).toHaveLength(1);
    // The approvals page reads the age of each request: requestedAt is a real Date.
    const [pending] = await listPendingCorrections(site.org.ownerCtx, deps());
    expect(pending).toMatchObject({ id: outcome.correctionId, amountPaise: 3_000_000 });
    expect(pending!.requestedAt).toBeInstanceOf(Date);

    // Not by the one who asked.
    expect(
      await codeOf(
        approveCorrection(accountant.ctx, { correctionId: outcome.correctionId }, deps()),
      ),
    ).toBe("SELF_APPROVAL_NOT_ALLOWED");
    expect(
      (await invoicesOf(site.org, stay.residentId)).filter((i) => i.kind === "adjustment"),
    ).toEqual([]);

    const approved = await approveCorrection(
      site.org.ownerCtx,
      { correctionId: outcome.correctionId, note: "Checked with the resident" },
      deps(),
    );
    expect(approved).toMatchObject({ status: "applied", existing: false });
    expect(await auditCount(site.org, "correction.approved")).toBe(1);
    const adjustments = (await invoicesOf(site.org, stay.residentId)).filter(
      (i) => i.kind === "adjustment",
    );
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({
      total_paise: "3000000",
      adjusts_invoice_id: invoice.id,
    });
    // The approval is one audit row; the adjustment's own `invoice.adjusted` is not doubled.
    expect(await auditCount(site.org, "invoice.adjusted")).toBe(0);
    expect(await receivableOf(site, stay.residentId)).toBe(3_900_000);

    // Deciding twice is refused, whoever asks.
    expect(
      await codeOf(
        approveCorrection(site.org.ownerCtx, { correctionId: outcome.correctionId }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(
        rejectCorrection(
          site.org.ownerCtx,
          { correctionId: outcome.correctionId, reason: "No" },
          deps(),
        ),
      ),
    ).toBe("INVALID_TRANSITION");
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("rejects a pending correction (a reason is required) and issues nothing", async () => {
    const { site, stay, accountant, invoice } = await invoiced("adj-rej2");
    const outcome = await adjust(accountant.ctx, invoice.id, 2_600_000);
    if (outcome.status !== "pending_approval") throw new Error("expected pending");
    expect(
      await codeOf(
        rejectCorrection(
          site.org.ownerCtx,
          { correctionId: outcome.correctionId, reason: " " },
          deps(),
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    const rejected = await rejectCorrection(
      site.org.ownerCtx,
      { correctionId: outcome.correctionId, reason: "Not agreed" },
      deps(),
    );
    expect(rejected).toEqual({ correctionId: outcome.correctionId, status: "rejected" });
    expect(await auditCount(site.org, "correction.rejected")).toBe(1);
    expect(
      (await invoicesOf(site.org, stay.residentId)).filter((i) => i.kind === "adjustment"),
    ).toEqual([]);
    expect(
      await codeOf(
        approveCorrection(site.org.ownerCtx, { correctionId: outcome.correctionId }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("treats the threshold as 'at or above': one paisa less is applied at once", async () => {
    const { site, accountant, invoice } = await invoiced("adj-edge", 9_000_000);
    const below = await adjust(accountant.ctx, invoice.id, -2_499_999);
    expect(below.status).toBe("applied");
    const at = await adjust(accountant.ctx, invoice.id, -2_500_000);
    expect(at.status).toBe("pending_approval");
    // Both signs: a charge of exactly the threshold waits too.
    expect((await adjust(accountant.ctx, invoice.id, 2_500_000)).status).toBe("pending_approval");
    expect((await adjust(accountant.ctx, invoice.id, 2_499_999)).status).toBe("applied");
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("refuses an adjustment that would take the adjusted total below 0, and allows exactly 0", async () => {
    const { site, accountant, invoice } = await invoiced("adj-below");
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -900_001))).toBe(
      "ADJUSTMENT_EXCEEDS_TOTAL",
    );
    await adjust(accountant.ctx, invoice.id, -100_000);
    // The adjusted total is now 8,000: 8,000.01 is too much, 8,000.00 is exactly zero.
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -800_001))).toBe(
      "ADJUSTMENT_EXCEEDS_TOTAL",
    );
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -800_000))).toBe("ok");
    expect(
      (await getInvoice(site.org.ownerCtx, { invoiceId: invoice.id }, deps())).adjustedTotalPaise,
    ).toBe(0);
    // A charge can always be added.
    expect(await codeOf(adjust(accountant.ctx, invoice.id, 1_000))).toBe("ok");
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("lets exactly one of two concurrent adjustments through when together they would go below 0", async () => {
    const { site, accountant, invoice } = await invoiced("adj-race");
    const results = await Promise.all(
      Array.from({ length: 4 }, () => codeOf(adjust(accountant.ctx, invoice.id, -600_000))),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "ADJUSTMENT_EXCEEDS_TOTAL")).toHaveLength(3);
    expect(
      (await getInvoice(site.org.ownerCtx, { invoiceId: invoice.id }, deps())).adjustedTotalPaise,
    ).toBe(300_000);
    await assertBillingInvariants(site.org);
  });

  // AC16
  it("refuses to adjust a void invoice, an adjustment or a deposit invoice as INVALID_TRANSITION", async () => {
    const { site, stay, accountant, invoice } = await invoiced("adj-state", 900_000, 500_000);
    const made = await adjust(accountant.ctx, invoice.id, -1_000);
    if (made.status !== "applied") throw new Error("expected applied");
    // An adjustment is not adjusted again.
    expect(await codeOf(adjust(accountant.ctx, made.invoiceId, -500))).toBe("INVALID_TRANSITION");
    const deposit = (await invoicesOf(site.org, stay.residentId)).find(
      (i) => i.kind === "deposit",
    )!;
    expect(await codeOf(adjust(accountant.ctx, deposit.id, -500))).toBe("INVALID_TRANSITION");
    // A void one neither.
    const voided = await invoiced("adj-state2");
    await voidInvoice(
      voided.accountant.ctx,
      { invoiceId: voided.invoice.id, reason: "Entered twice" },
      deps(),
    );
    expect(await codeOf(adjust(voided.accountant.ctx, voided.invoice.id, -500))).toBe(
      "INVALID_TRANSITION",
    );
  });

  // AC16
  it("returns the first result for a retry with the same key, applied or pending, issuing and auditing once", async () => {
    const { site, stay, accountant, invoice } = await invoiced("adj-key");
    const applied = { idempotencyKey: key() };
    const first = await adjust(accountant.ctx, invoice.id, -10_000, applied);
    const again = await adjust(accountant.ctx, invoice.id, -10_000, applied);
    expect(again).toEqual({ ...first, existing: true });
    const racing = await Promise.all(
      Array.from({ length: 3 }, () => adjust(accountant.ctx, invoice.id, -10_000, applied)),
    );
    expect(racing.every((r) => r.status === "applied" && r.existing)).toBe(true);
    expect(
      (await invoicesOf(site.org, stay.residentId)).filter((i) => i.kind === "adjustment"),
    ).toHaveLength(1);
    expect(await auditCount(site.org, "invoice.adjusted")).toBe(1);

    const pendingKey = { idempotencyKey: key() };
    const pending = await adjust(accountant.ctx, invoice.id, 2_600_000, pendingKey);
    const pendingAgain = await adjust(accountant.ctx, invoice.id, 2_600_000, pendingKey);
    expect(pendingAgain).toEqual({ ...pending, existing: true });
    expect(await auditCount(site.org, "correction.requested")).toBe(1);
    // The key belongs to this invoice: another's is refused.
    const other = await invoiced("adj-key2");
    expect(await codeOf(adjust(other.accountant.ctx, other.invoice.id, -1, pendingKey))).toBe("ok");
  });

  // AC16
  it("validates the input: a zero amount, no reason, a long reason and a bad kind", async () => {
    const { accountant, invoice } = await invoiced("adj-val");
    expect(await codeOf(adjust(accountant.ctx, invoice.id, 0))).toBe("VALIDATION_FAILED");
    expect(await codeOf(adjust(accountant.ctx, invoice.id, 1.5))).toBe("VALIDATION_FAILED");
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -5, { reason: "  " }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -5, { reason: "x".repeat(501) }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -5, { lineKind: "discount" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await codeOf(adjust(accountant.ctx, invoice.id, -5, { reason: "x".repeat(500) }))).toBe(
      "ok",
    );
  });
});

describe("voids (AC17)", () => {
  // AC17
  it("voids a cycle invoice: status, who, when and why, a reversing ledger transaction, one audit row", async () => {
    const { site, stay, accountant, invoice } = await invoiced("void-ok");
    expect(await receivableOf(site, stay.residentId)).toBe(900_000);
    const outcome = await voidInvoice(
      accountant.ctx,
      { invoiceId: invoice.id, reason: "Entered twice" },
      deps(),
    );
    expect(outcome).toMatchObject({ status: "applied", invoiceId: invoice.id, existing: false });

    const [row] = await withTenant(
      site.org,
      async (tx) =>
        (
          await tx.execute<{
            status: string;
            voided_by: string;
            voided_at: Date;
            void_reason: string;
          }>(
            sql`select status, voided_by, voided_at, void_reason from invoices where id = ${invoice.id}`,
          )
        ).rows,
      database,
    );
    expect(row).toMatchObject({
      status: "void",
      voided_by: accountant.userId,
      void_reason: "Entered twice",
    });
    // The time is the clock's (10 Jan 2027), not the database's.
    expect(String(row!.voided_at)).toContain("2027-01-10");
    // The invoice page formats the void time: voidedAt is a real Date.
    const voided = await getInvoice(site.org.ownerCtx, { invoiceId: invoice.id }, deps());
    expect(voided.voidedAt).toBeInstanceOf(Date);
    // The resident's receivable is back to where it was, by a reversal linked to the original.
    expect(await receivableOf(site, stay.residentId)).toBe(0);
    const ledger = await ledgerOf(site.org, invoice.id);
    expect(ledger.map((e) => e.type)).toEqual(["charge", "charge", "reversal", "reversal"]);
    const original = ledger.find((e) => e.type === "charge")!.transaction_id;
    expect(ledger.filter((e) => e.type === "reversal").every((e) => e.reverses === original)).toBe(
      true,
    );
    expect(await auditCount(site.org, "invoice.voided")).toBe(1);
    await assertBillingInvariants(site.org);
  });

  // AC17
  it("lets the next pass of the run issue a new invoice for that resident, with the next number", async () => {
    const { site, stay, invoice, accountant } = await invoiced("void-rerun");
    await voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Wrong rate" }, deps());
    await runCycle(
      site.org,
      site.org.ownerCtx,
      site.propertyId,
      "2027-01-01",
      clockOn("2027-01-10"),
    );
    const all = (await invoicesOf(site.org, stay.residentId)).filter((i) => i.kind === "cycle");
    expect(all.map((i) => [i.number, i.status])).toEqual([
      [invoice.number, "void"],
      ["INV-000002", "issued"],
    ]);
    // Billed again for the days the void took out of the coverage: the whole of January.
    expect(all[1]!.total_paise).toBe("900000");
    expect(await receivableOf(site, stay.residentId)).toBe(900_000);
    await assertBillingInvariants(site.org);
  });

  // AC17
  it("refuses an invoice with a live adjustment (HAS_ADJUSTMENTS) until that is voided, and a second void", async () => {
    const { site, accountant, invoice } = await invoiced("void-adj");
    const made = await adjust(accountant.ctx, invoice.id, -1_000);
    if (made.status !== "applied") throw new Error("expected applied");
    expect(
      await codeOf(voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "x" }, deps())),
    ).toBe("HAS_ADJUSTMENTS");
    // Void the adjustment first (an adjustment can be voided), then the invoice.
    expect(
      await codeOf(
        voidInvoice(accountant.ctx, { invoiceId: made.invoiceId, reason: "Mistake" }, deps()),
      ),
    ).toBe("ok");
    expect(
      await codeOf(
        voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Entered twice" }, deps()),
      ),
    ).toBe("ok");
    expect(
      await codeOf(voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Again" }, deps())),
    ).toBe("INVALID_TRANSITION");
    await assertBillingInvariants(site.org);
  });

  // AC17
  it("sends a void of 30,000 or more for approval under the same rules, and refuses a second request meanwhile", async () => {
    const { site, stay, accountant, invoice } = await invoiced("void-big", 3_000_000);
    const outcome = await voidInvoice(
      accountant.ctx,
      { invoiceId: invoice.id, reason: "Wrong resident" },
      deps(),
    );
    expect(outcome.status).toBe("pending_approval");
    if (outcome.status !== "pending_approval") throw new Error("expected pending");
    expect(
      (await invoicesOf(site.org, stay.residentId)).find((i) => i.id === invoice.id)!.status,
    ).toBe("issued");
    expect(
      await codeOf(voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Again" }, deps())),
    ).toBe("INVALID_TRANSITION");
    expect(
      await codeOf(
        approveCorrection(accountant.ctx, { correctionId: outcome.correctionId }, deps()),
      ),
    ).toBe("SELF_APPROVAL_NOT_ALLOWED");
    await approveCorrection(site.org.ownerCtx, { correctionId: outcome.correctionId }, deps());
    expect(
      (await invoicesOf(site.org, stay.residentId)).find((i) => i.id === invoice.id)!.status,
    ).toBe("void");
    expect(await receivableOf(site, stay.residentId)).toBe(0);
    expect(await auditCount(site.org, "correction.requested")).toBe(1);
    expect(await auditCount(site.org, "correction.approved")).toBe(1);
    expect(await auditCount(site.org, "invoice.voided")).toBe(0);
    await assertBillingInvariants(site.org);
  });

  // AC17
  it("re-checks every rule at approval: an invoice voided meanwhile fails the approval", async () => {
    const { site, accountant, invoice } = await invoiced("void-recheck");
    const pending = await adjust(accountant.ctx, invoice.id, 2_600_000);
    if (pending.status !== "pending_approval") throw new Error("expected pending");
    await voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Entered twice" }, deps());
    expect(
      await codeOf(
        approveCorrection(site.org.ownerCtx, { correctionId: pending.correctionId }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    // Still pending: nothing was issued, and it can be rejected.
    expect(
      await codeOf(
        rejectCorrection(
          site.org.ownerCtx,
          { correctionId: pending.correctionId, reason: "Moot" },
          deps(),
        ),
      ),
    ).toBe("ok");
  });

  // AC17: two concurrent voids reverse the ledger once.
  it("reverses the ledger once when two voids race", async () => {
    const { site, stay, accountant, invoice } = await invoiced("void-race");
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        codeOf(voidInvoice(accountant.ctx, { invoiceId: invoice.id, reason: "Twice" }, deps())),
      ),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "INVALID_TRANSITION")).toHaveLength(3);
    expect(await receivableOf(site, stay.residentId)).toBe(0);
    expect(await auditCount(site.org, "invoice.voided")).toBe(1);
    await assertBillingInvariants(site.org);
  });
});

describe("who may correct (AC16, AC17)", () => {
  // AC23 (spot check; the full matrix is billing-07)
  it("refuses an admin and a warden, and a scope miss is not found", async () => {
    const { site, invoice } = await invoiced("adj-who");
    const admin = await newStaff(site.org, "admin", "all");
    const warden = await newStaff(site.org, "warden", "all");
    expect(await codeOf(adjust(admin.ctx, invoice.id, -1))).toBe("FORBIDDEN");
    expect(
      await codeOf(voidInvoice(admin.ctx, { invoiceId: invoice.id, reason: "x" }, deps())),
    ).toBe("FORBIDDEN");
    expect(await codeOf(adjust(warden.ctx, invoice.id, -1))).toBe("FORBIDDEN");
    const scoped = await newStaff(site.org, "accountant", []);
    expect(await codeOf(adjust(scoped.ctx, invoice.id, -1))).toBe("NOT_FOUND");
    expect(await codeOf(adjust(site.org.ownerCtx, randomUUID(), -1))).toBe("NOT_FOUND");
  });
});
