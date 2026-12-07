import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { systemClock, type Clock } from "../adapters/clock";
import { auditAsSystem } from "../audit/record";
import type { Database } from "../db/client";
import { documents, memberships, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { newStaffCtxFor } from "./demo-ctx";
import { newStorageKey, type FileStorage } from "../files";
import type { OrgRole } from "@/lib/roles";
import { recordPaymentInTx } from "../payments/record";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import { approveSettlement } from "./approval";
import { confirmExit } from "./exit";
import { submitNotice } from "./notices";
import { prepareSettlement } from "./prepare";
import { recordRefund } from "./refund";
import { submitSettlement } from "./approval";
import { settlementForStay } from "./view";

/*
 * Demo data for checkout (spec checkout-and-settlement AC22, ADR-017): on the demo property one
 * active notice (the demo resident's, recorded by the owner on their behalf), one resident who
 * moved out with a settlement waiting for approval (two deductions, one evidence file) and one
 * with a refunded settlement. Everything goes through the real services as the demo owner,
 * warden and accountant, with fixed idempotency keys. Idempotent: an organisation that has any
 * notice is left alone.
 */

export interface DemoCheckoutSite {
  orgId: string;
  /** The demo accounts by role (`seedDemo`'s result). */
  accounts: { role: OrgRole; userId: string }[];
  residentUserId: string;
}

export interface DemoCheckoutResult {
  noticesCreated: number;
  settlementsCreated: number;
}

/** A 1x1 transparent PNG: the evidence file. */
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcMAAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export function seedDemoCheckout(
  database: Database,
  site: DemoCheckoutSite,
  clock: Clock = systemClock,
  options: {
    storage?: FileStorage;
    limits?: { APPROVAL_THRESHOLD_PAISE?: number };
  } = {},
): Promise<DemoCheckoutResult> {
  // The demo organisation's audit rows are the system's (spec identity AC20).
  return auditAsSystem(() => seedCheckout(database, site, clock, options));
}

async function seedCheckout(
  database: Database,
  site: DemoCheckoutSite,
  clock: Clock = systemClock,
  options: {
    storage?: FileStorage;
    limits?: { APPROVAL_THRESHOLD_PAISE?: number };
  } = {},
): Promise<DemoCheckoutResult> {
  const { orgId } = site;
  const facts = await withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      if (!property) return null;
      const { rows: anyNotice } = await tx.execute<{ n: string }>(
        sql`select count(*)::text as n from notices`,
      );
      if (Number(anyNotice[0]!.n) > 0) return null;
      const { rows: stays } = await tx.execute<{
        stay_id: string;
        resident_id: string;
        user_id: string | null;
      }>(sql`
        select s.id as stay_id, s.resident_id, r.user_id
          from stays s join residents r on r.id = s.resident_id
         where s.org_id = ${orgId} and s.property_id = ${property.id}
           and s.kind = 'stay' and s.status = 'active' and s.checked_in_at is not null
         order by s.id`);
      const members = await tx
        .select({ id: memberships.id, userId: memberships.userId, role: memberships.role })
        .from(memberships)
        .where(eq(memberships.orgId, orgId))
        .orderBy(asc(memberships.id));
      return { propertyId: property.id, stays, members };
    },
    database,
  );
  if (!facts) return { noticesCreated: 0, settlementsCreated: 0 };

  const ctxOf = (role: OrgRole) => newStaffCtxFor(orgId, role, site.accounts, facts.members);
  const owner = ctxOf("owner");
  const warden = ctxOf("warden");
  const accountant = ctxOf("accountant");
  if (!owner || !warden || !accountant) return { noticesCreated: 0, settlementsCreated: 0 };
  const deps = { database, clock, ...(options.limits ? { limits: options.limits } : {}) };

  const mine = facts.stays.find((s) => s.user_id === site.residentUserId);
  const others = facts.stays.filter((s) => s.user_id !== site.residentUserId);
  if (!mine || others.length < 2) return { noticesCreated: 0, settlementsCreated: 0 };
  let noticesCreated = 0;
  let settlementsCreated = 0;

  await submitNotice(
    owner,
    {
      stayId: mine.stay_id,
      reason: "Planning to move out at the end of the semester",
      idempotencyKey: "demo-checkout-notice-resident",
    },
    deps,
  );
  noticesCreated++;

  // Two residents move out: one settlement waits for approval, the other is refunded.
  const stories = [
    { stay: others[0]!, key: "pending" },
    { stay: others[1]!, key: "refunded" },
  ] as const;
  for (const { stay, key } of stories) {
    await submitNotice(
      owner,
      {
        stayId: stay.stay_id,
        reason: "Moving out, recorded at the desk",
        idempotencyKey: `demo-checkout-notice-${key}`,
      },
      deps,
    );
    noticesCreated++;
    await confirmExit(
      warden,
      { stayId: stay.stay_id, keysReturned: true, idempotencyKey: `demo-checkout-exit-${key}` },
      deps,
    );
    // Settle what the resident owes so the refund story has a deposit to give back.
    if (key === "refunded") {
      await withTenant(
        { orgId },
        async (tx) => {
          const { rows } = await tx.execute<{ dues: string }>(
            sql`select coalesce(sum(amount_paise), 0)::text as dues from ledger_entries
                 where org_id = ${orgId} and resident_id = ${stay.resident_id}
                   and account = 'receivable'`,
          );
          const dues = Number(rows[0]!.dues);
          if (dues > 0) {
            await recordPaymentInTx(
              tx,
              { system: true, orgId },
              {
                residentId: stay.resident_id,
                propertyId: facts.propertyId,
                amountPaise: dues,
                method: "cash",
                receivedOn: clock.now().toISOString().slice(0, 10),
                idempotencyKey: "demo-checkout-dues-refunded",
              },
              clock.now(),
            );
          }
        },
        database,
      );
    }
    const prepared = await prepareSettlement(
      warden,
      {
        stayId: stay.stay_id,
        inspection: {
          items: [
            { area: "Bed and mattress", condition: "ok" },
            { area: "Cupboard", condition: "damaged", note: "Door hinge broken" },
            { area: "Floor", condition: "dirty" },
          ],
          notes: "Room otherwise in good order.",
        },
        deductions: [
          { category: "damage", description: "Cupboard hinge", amountPaise: 150_000 },
          { category: "cleaning", description: "Deep clean", amountPaise: 50_000 },
        ],
      },
      deps,
    );
    settlementsCreated++;
    if (key === "pending") {
      // One evidence file on the first deduction.
      const storage = options.storage ?? (await import("../files")).getStorage();
      const storageKey = newStorageKey(orgId);
      await storage.putObject({ key: storageKey, body: PNG, contentType: "image/png" });
      await withTenant(
        { orgId },
        async (tx) => {
          await tx.insert(documents).values({
            orgId,
            ownerType: "settlement",
            ownerId: prepared.settlementId,
            kind: "evidence",
            storageKey,
            fileName: "cupboard.png",
            contentType: "image/png",
            sizeBytes: PNG.length,
            status: "uploaded",
            uploadedBy: warden.userId,
            uploadedAt: clock.now(),
          });
        },
        database,
      );
    }
    await submitSettlement(warden, { settlementId: prepared.settlementId }, deps);
    if (key === "refunded") {
      const view = (await settlementForStay(owner, { stayId: stay.stay_id }, deps))!;
      const done = await approveSettlement(
        accountant,
        { settlementId: prepared.settlementId, expectedRefundablePaise: view.figures.R },
        deps,
      );
      if (done.status === "approved") {
        await recordRefund(
          accountant,
          {
            settlementId: prepared.settlementId,
            amountPaise: done.refundablePaise,
            method: "bank_transfer",
            reference: "DEMO-REFUND-0001",
            paidOn: clock.now().toISOString().slice(0, 10),
            idempotencyKey: "demo-checkout-refund",
          },
          deps,
        );
      }
    }
  }
  return { noticesCreated, settlementsCreated };
}
