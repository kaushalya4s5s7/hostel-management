import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  authorizeProofDownload,
  requestProofUpload,
  reviewPaymentProof,
  submitPaymentClaim,
} from "@/server/payments/claims";
import { newPortalResident } from "../support/allocation";
import { claim, claimFixture, uploadProof } from "../support/payments-claims";
import { auditCount, codeOf, placeStay } from "../support/billing";
import { database, newStaff, pool } from "../support/inventory";
import {
  allocationsOf,
  assertPaymentInvariants,
  invoiceMoney,
  ledgerOfPayment,
  paymentsOf,
  payDeps,
} from "../support/payments";

/**
 * Payment claims and proof review (payments-and-ledger-05, AC18): a resident reports a payment
 * with a proof file, staff accept or reject it, the proof route serves the right people only.
 */
afterAll(() => pool.end());

describe("payment claims (AC18)", () => {
  // AC18
  it("a claim is pending with a pending proof, no receipt and no ledger posting; a retry returns the first; the fourth pending claim is refused", async () => {
    const f = await claimFixture("claim-submit");
    const key = randomUUID();
    const doc1 = await uploadProof(f.site, f.resident.ctx, f.local);
    const first = await claim(f, doc1, { idempotencyKey: key });
    const again = await claim(f, doc1, { idempotencyKey: key, amountPaise: 100 });
    expect(again).toEqual({ paymentId: first.paymentId, existing: true });
    const [payment] = await paymentsOf(f.site.org, f.resident.residentId);
    expect(payment).toMatchObject({
      status: "pending",
      proof_status: "pending",
      receipt_number: null,
      ledger_transaction_id: null,
      method: "upi_offline",
      received_on: "2026-12-09",
    });
    expect(await ledgerOfPayment(f.site.org, first.paymentId)).toEqual([]);
    expect(await auditCount(f.site.org, "payment.claimed")).toBe(1);
    for (let i = 0; i < 2; i += 1) {
      await claim(f, await uploadProof(f.site, f.resident.ctx, f.local));
    }
    expect(await codeOf(claim(f, await uploadProof(f.site, f.resident.ctx, f.local)))).toBe(
      "TOO_MANY_CLAIMS",
    );
    await assertPaymentInvariants(f.site.org);
  });

  // AC18
  it("rejects bad claims and another resident's proof, and refuses staff", async () => {
    const f = await claimFixture("claim-invalid");
    const doc = await uploadProof(f.site, f.resident.ctx, f.local);
    expect(await codeOf(claim(f, doc, { reference: undefined }))).toBe("VALIDATION_FAILED");
    expect(await codeOf(claim(f, doc, { paidOn: "2026-12-11" }))).toBe("VALIDATION_FAILED");
    expect(await codeOf(claim(f, doc, { amountPaise: 0 }))).toBe("VALIDATION_FAILED");
    expect(await codeOf(claim(f, randomUUID()))).toBe("NOT_FOUND");
    const other = await newPortalResident(f.site.org, "Other");
    await placeStay(f.site.org, {
      propertyId: f.site.propertyId,
      bedId: f.site.bedIds[1]!,
      residentId: other.residentId,
      from: "2026-12-01",
    });
    const theirs = await uploadProof(f.site, other.ctx, f.local);
    expect(await codeOf(claim(f, theirs))).toBe("NOT_FOUND");
    expect(
      await codeOf(
        submitPaymentClaim(
          f.site.accountant,
          {
            amountPaise: 100,
            method: "cash",
            paidOn: "2026-12-09",
            proofDocumentId: doc,
            idempotencyKey: randomUUID(),
          },
          f.deps,
        ),
      ),
    ).toBe("FORBIDDEN");
    // A file that isn't what it says it is, and a type that isn't allowed.
    expect(
      await codeOf(
        uploadProof(
          f.site,
          f.resident.ctx,
          f.local,
          new TextEncoder().encode("<html>"),
          "image/png",
        ),
      ),
    ).toBe("UPLOAD_MISMATCH");
    expect(
      await codeOf(
        requestProofUpload(
          f.resident.ctx,
          { fileName: "x.exe", contentType: "application/x-msdownload", sizeBytes: 10 },
          f.deps,
        ),
      ),
    ).toBe("FILE_TYPE_NOT_ALLOWED");
  });

  // AC18
  it("accepting succeeds the claim with allocation, receipt, ledger and a notice; rejecting fails it with the note; a second review is INVALID_TRANSITION", async () => {
    const f = await claimFixture("claim-review");
    const accepted = await claim(f, await uploadProof(f.site, f.resident.ctx, f.local));
    const rejected = await claim(f, await uploadProof(f.site, f.resident.ctx, f.local), {
      amountPaise: 100_000,
      reference: "UTR999",
    });
    expect(
      await codeOf(
        reviewPaymentProof(
          f.site.accountant,
          { paymentId: rejected.paymentId, decision: "reject" },
          payDeps(),
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    const result = await reviewPaymentProof(
      f.site.accountant,
      { paymentId: accepted.paymentId, decision: "accept" },
      payDeps(),
    );
    expect(result).toMatchObject({ status: "succeeded", receiptNumber: "RCT-000001" });
    const rows = await paymentsOf(f.site.org, f.resident.residentId);
    const done = rows.find((r) => r.id === accepted.paymentId)!;
    expect(done).toMatchObject({
      status: "succeeded",
      proof_status: "accepted",
      received_on: "2026-12-09",
    });
    expect(
      (await allocationsOf(f.site.org, { paymentId: accepted.paymentId })).map(
        (a) => a.amount_paise,
      ),
    ).toEqual(["900000"]);
    expect((await invoiceMoney(f.site.org, f.invoice.invoiceId)).status).toBe("paid");
    expect(
      (await ledgerOfPayment(f.site.org, accepted.paymentId)).map((e) => [
        e.account,
        e.amount_paise,
      ]),
    ).toEqual([
      ["cash_clearing", "900000"],
      ["receivable", "-900000"],
    ]);
    await reviewPaymentProof(
      f.site.accountant,
      { paymentId: rejected.paymentId, decision: "reject", note: "The screenshot is blurry" },
      payDeps(),
    );
    const no = (await paymentsOf(f.site.org, f.resident.residentId)).find(
      (r) => r.id === rejected.paymentId,
    )!;
    expect(no).toMatchObject({ status: "failed", proof_status: "rejected", receipt_number: null });
    expect(await ledgerOfPayment(f.site.org, rejected.paymentId)).toEqual([]);
    const notices = await withTenant(
      f.site.org,
      async (tx) =>
        (
          await tx.execute<{ title: string }>(
            sql`select title from notifications where user_id = ${f.resident.userId} order by created_at`,
          )
        ).rows.map((r) => r.title),
      database,
    );
    expect(notices).toEqual([
      "Payment received: RCT-000001",
      "A payment you reported was not accepted",
    ]);
    expect(await auditCount(f.site.org, "payment.proof_reviewed")).toBe(2);
    for (const id of [accepted.paymentId, rejected.paymentId]) {
      expect(
        await codeOf(
          reviewPaymentProof(f.site.accountant, { paymentId: id, decision: "accept" }, payDeps()),
        ),
      ).toBe("INVALID_TRANSITION");
    }
    await assertPaymentInvariants(f.site.org);
  });

  // AC18
  it("serves the proof to the accountant (audited) and the resident, and gives everyone else the same NOT_FOUND", async () => {
    const f = await claimFixture("claim-proof");
    const doc = await uploadProof(f.site, f.resident.ctx, f.local);
    // The resident can fetch it before it is attached to a claim.
    expect((await authorizeProofDownload(f.resident.ctx, doc, f.deps)).url).toContain("token=");
    await claim(f, doc);
    const before = await auditCount(f.site.org, "document.viewed");
    expect((await authorizeProofDownload(f.site.accountant, doc, f.deps)).url).toContain("token=");
    expect(await auditCount(f.site.org, "document.viewed")).toBe(before + 1);
    expect((await authorizeProofDownload(f.resident.ctx, doc, f.deps)).url).toContain("token=");
    expect(await auditCount(f.site.org, "document.viewed")).toBe(before + 1);

    const warden = await newStaff(f.site.org, "warden");
    const outside = await newStaff(f.site.org, "accountant", []);
    const other = await newPortalResident(f.site.org, "Other");
    const stranger = await claimFixture("claim-proof2");
    const support = { ...f.site.accountant, support: { until: new Date(Date.now() + 3_600_000) } };
    const results = await Promise.all(
      [warden.ctx, outside.ctx, other.ctx, stranger.site.accountant, support].map((ctx) =>
        authorizeProofDownload(ctx, doc, f.deps).then(
          () => "ok",
          (e: unknown) => `${(e as { code: string }).code}|${(e as Error).message}`,
        ),
      ),
    );
    expect(new Set(results)).toEqual(new Set(["NOT_FOUND|We couldn't find that."]));
    expect(await codeOf(authorizeProofDownload(f.site.accountant, randomUUID(), f.deps))).toBe(
      "NOT_FOUND",
    );
  });
});
