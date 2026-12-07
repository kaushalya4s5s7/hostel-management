import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import {
  confirmProofUpload,
  requestProofUpload,
  submitPaymentClaim,
  type ClaimDeps,
} from "@/server/payments/claims";
import { newPortalResident } from "./allocation";
import { LIMITS, placeStay } from "./billing";
import { database } from "./inventory";
import { adhoc, payDeps, paySite, type PaySite } from "./payments";

/** Setup shared by the claim tests (payments-and-ledger-05): proof uploads to local storage. */

export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

export async function storage() {
  return createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-proof-")),
    secret: "test-only-secret-0123456789abcdef-proofs",
  });
}

export function claimDeps(local: Awaited<ReturnType<typeof storage>>, max = 3): ClaimDeps {
  return {
    ...payDeps(),
    storage: local,
    limits: { ...LIMITS, MAX_UPLOAD_BYTES: 5_242_880, PAYMENT_CLAIMS_MAX_PENDING: max },
  };
}

export async function uploadProof(
  site: PaySite,
  ctx: Parameters<typeof requestProofUpload>[0],
  local: Awaited<ReturnType<typeof storage>>,
  bytes: Uint8Array = PNG,
  contentType = "image/png",
) {
  const deps = claimDeps(local);
  const { documentId } = await requestProofUpload(
    ctx,
    { fileName: "upi screenshot.png", contentType, sizeBytes: bytes.length },
    deps,
  );
  const key = (
    await withTenant(
      site.org,
      (tx) =>
        tx.execute<{ storage_key: string }>(
          sql`select storage_key from documents where id = ${documentId}`,
        ),
      database,
    )
  ).rows[0]!.storage_key;
  await local.putObject({ key, body: bytes, contentType });
  await confirmProofUpload(ctx, { documentId }, deps);
  return documentId;
}

export async function claimFixture(label: string) {
  const site = await paySite(label, 4);
  const resident = await newPortalResident(site.org, "Claimant");
  await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    residentId: resident.residentId,
    from: "2026-12-01",
  });
  const invoice = await adhoc(site, resident.residentId, 9000, "2027-01-01");
  const local = await storage();
  return { site, resident, invoice, local, deps: claimDeps(local) };
}

export const claim = (
  f: Pick<Awaited<ReturnType<typeof claimFixture>>, "resident" | "deps">,
  documentId: string,
  extra: Record<string, unknown> = {},
) =>
  submitPaymentClaim(
    f.resident.ctx,
    {
      amountPaise: 900_000,
      method: "upi_offline",
      paidOn: "2026-12-09",
      reference: "UTR123456",
      proofDocumentId: documentId,
      idempotencyKey: randomUUID(),
      ...extra,
    },
    f.deps,
  );

/** The claim fixture for a resident who already exists in `site` (the scripted month). */
export async function claimFixtureFor(
  site: PaySite,
  resident: Awaited<ReturnType<typeof newPortalResident>>,
) {
  const local = await storage();
  return { site, resident, local, deps: claimDeps(local) };
}
