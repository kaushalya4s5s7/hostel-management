import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { propertyDate } from "@/lib/dates";
import { systemClock, type Clock } from "../adapters/clock";
import {
  createSimulatedProvider,
  signSimulated,
  SIMULATED_SIGNATURE_HEADER,
} from "../adapters/payments/simulated";
import { recordAudit } from "../audit/record";
import { issueInvoice, loadPropertyContext } from "../billing/engine";
import type { Database } from "../db/client";
import { documents, payments, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { newStorageKey, type FileStorage } from "../files";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import { lockOpenInvoices } from "./allocate";
import { handleWebhook } from "./online";
import { recordPaymentInTx } from "./record";
import { reversePaymentInTx } from "./reverse";
import { matchRow } from "./settlements";

/*
 * Demo payments for the demo organisation (spec payments-and-ledger AC27, ADR-017): on DEMO-1, a
 * cash payment in full, a partial UPI payment, an advance that a later invoice used, a succeeded
 * simulated online payment (a signed event through the real webhook handler) with a matched
 * settlement and its fee, a reversed payment, one pending claim from the demo resident with a
 * small PNG proof and one unmatched settlement row. The demo resident keeps open invoices to pay
 * through the simulated checkout. All by the system (no actor), like the other demo seeds, through
 * the services' own write paths (`recordPaymentInTx`, `reversePaymentInTx`, `issueInvoice`).
 * Idempotent: an organisation that has payments is left alone.
 */

export interface DemoPaymentsSite {
  orgId: string;
  /** The demo resident's account, for the pending claim. */
  residentUserId: string;
}

export interface DemoPaymentsResult {
  paymentsCreated: number;
}

/** A 1x1 transparent PNG: the proof the demo claim carries. */
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcMAAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export async function seedDemoPayments(
  database: Database,
  site: DemoPaymentsSite,
  clock: Clock = systemClock,
  options: { storage?: FileStorage } = {},
): Promise<DemoPaymentsResult> {
  const { orgId } = site;
  const now = clock.now();
  const system = { system: true as const, orgId };

  const facts = await withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id, timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      if (!property) return null;
      const { rows: existing } = await tx.execute<{ n: string }>(
        sql`select count(*)::text as n from payments`,
      );
      if (Number(existing[0]!.n) > 0) return null;
      // Residents with something open in the demo property, the demo resident excluded.
      const { rows } = await tx.execute<{ resident_id: string; due: string }>(sql`
        select i.resident_id,
               sum(i.total_paise + coalesce((select sum(a.total_paise) from invoices a
                        where a.adjusts_invoice_id = i.id and a.status <> 'void'), 0))::text as due
          from invoices i join residents r on r.id = i.resident_id and r.org_id = i.org_id
         where i.org_id = ${orgId} and i.property_id = ${property.id}
           and i.kind in ('cycle', 'adhoc', 'deposit') and i.status = 'issued'
           and (r.user_id is distinct from ${site.residentUserId})
         group by i.resident_id order by i.resident_id limit 6`);
      const { rows: mine } = await tx.execute<{ id: string }>(
        sql`select id from residents where org_id = ${orgId} and user_id = ${site.residentUserId}`,
      );
      return {
        propertyId: property.id,
        today: propertyDate(now, property.timezone),
        residents: rows.map((r) => ({ residentId: r.resident_id, duePaise: Number(r.due) })),
        demoResidentId: mine[0]?.id ?? null,
      };
    },
    database,
  );
  if (!facts || facts.residents.length < 2) return { paymentsCreated: 0 };

  // Two residents carry the story; the demo resident keeps their invoices to pay.
  const [first, second] = facts.residents as [
    { residentId: string; duePaise: number },
    { residentId: string; duePaise: number },
  ];
  const half = Math.max(100, Math.floor(first.duePaise / 2 / 100) * 100);
  const rest = Math.max(100, first.duePaise - half);
  const onlineAmount = Math.min(rest, 500_000);
  const base = { propertyId: facts.propertyId, receivedOn: facts.today };
  let created = 0;

  await withTenant(
    { orgId },
    async (tx) => {
      const record = (
        residentId: string,
        amountPaise: number,
        method: "cash" | "bank_transfer" | "upi_offline",
        key: string,
        reference?: string,
      ) =>
        recordPaymentInTx(
          tx,
          system,
          { ...base, residentId, amountPaise, method, reference, idempotencyKey: key },
          now,
        );

      // A cash payment in full, and a partial UPI payment.
      await record(second.residentId, second.duePaise, "cash", "demo-payments-cash-full");
      await record(
        first.residentId,
        half,
        "upi_offline",
        "demo-payments-upi-partial",
        "DEMO-UPI-0001",
      );
      created += 2;

      // An advance, which a later invoice then uses (credit is applied as it is issued).
      await record(
        second.residentId,
        300_000,
        "bank_transfer",
        "demo-payments-advance",
        "DEMO-NEFT-0001",
      );
      created += 1;
      const property = await loadPropertyContext(tx, orgId, facts.propertyId);
      const { rows: who } = await tx.execute<{
        full_name: string;
        phone_e164: string;
        room: string | null;
        bed: string | null;
      }>(sql`
        select r.full_name, r.phone_e164, ro.number as room, b.code as bed
          from residents r
          left join stays s on s.resident_id = r.id and s.org_id = r.org_id and s.kind = 'stay'
               and s.billing_start is not null
          left join beds b on b.id = s.bed_id
          left join rooms ro on ro.id = b.room_id
         where r.id = ${second.residentId} and r.org_id = ${orgId}
         order by s.billing_start desc nulls last limit 1`);
      await issueInvoice(tx, {
        property,
        residentId: second.residentId,
        resident: { name: who[0]!.full_name, phone: who[0]!.phone_e164 },
        stayId: null,
        kind: "adhoc",
        periodStart: null,
        issueDate: facts.today,
        dueDate: facts.today,
        lines: [
          {
            kind: "fee",
            description: "Laundry (paid from advance)",
            amountPaise: 200_000,
            stayId: null,
            stayChargeId: null,
            periodFrom: null,
            periodTo: null,
            capped: false,
          },
        ],
        beds: who[0]!.room && who[0]!.bed ? [{ room: who[0]!.room, bed: who[0]!.bed }] : [],
        lateFee: false,
        actor: null,
        idempotencyKey: "demo-payments-advance-invoice",
        ledgerType: "charge",
        auditAction: "invoice.issued",
      });

      // A payment that was reversed.
      const mistaken = await record(
        first.residentId,
        Math.min(rest, 100_000),
        "cash",
        "demo-payments-reversed",
      );
      await lockOpenInvoices(tx, orgId, first.residentId, facts.propertyId);
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, mistaken.paymentId))
        .for("update");
      await reversePaymentInTx(
        tx,
        payment!,
        { userId: null, role: null },
        "Recorded against the wrong resident",
        now,
      );
      created += 1;
    },
    database,
  );

  // A succeeded simulated online payment: a pending row, then a signed event through the real
  // webhook handler (its own transaction), then its settlement matched, which posts the fee.
  const secret = `demo-${randomUUID()}-${randomUUID()}`;
  const provider = createSimulatedProvider({ secret });
  const paymentId = randomUUID();
  await withTenant(
    { orgId },
    (tx) =>
      tx.execute(sql`
        insert into payments (id, org_id, property_id, resident_id, method, provider,
          provider_order_id, checkout_url, status, amount_paise, requested_invoice_ids,
          expires_at, idempotency_key)
        values (${paymentId}, ${orgId}, ${facts.propertyId}, ${first.residentId}, 'online',
          'simulated', ${`sim_order_${paymentId}`}, ${`/simulated-checkout/${paymentId}`},
          'pending', ${onlineAmount}, '{}', ${new Date(now.getTime() + 3_600_000).toISOString()},
          'demo-payments-online')`),
    database,
  );
  const body = new TextEncoder().encode(
    JSON.stringify({
      id: "sim_evt_demo_online",
      type: "payment.succeeded",
      orgId,
      paymentId,
      orderId: `sim_order_${paymentId}`,
      providerPaymentId: `sim_pay_${paymentId}`,
      amountPaise: onlineAmount,
    }),
  );
  await handleWebhook(
    body,
    new Headers({ [SIMULATED_SIGNATURE_HEADER]: signSimulated(secret, body) }),
    { provider, database, clock, log: { info: () => undefined, warn: () => undefined } },
  );
  const fee = Math.floor((onlineAmount * 2 + 50) / 100);
  const tax = Math.floor((fee * 18 + 50) / 118);
  const settlementId = randomUUID();
  await withTenant(
    { orgId },
    async (tx) => {
      await tx.execute(sql`
        insert into provider_settlements (id, org_id, provider, settlement_ref, provider_payment_id,
          gross_paise, fee_paise, tax_paise, net_paise, settled_on, notes_org)
        values (${settlementId}, ${orgId}, 'simulated', 'SIMSET-DEMO-1', ${`sim_pay_${paymentId}`},
          ${onlineAmount}, ${fee - tax}, ${tax}, ${onlineAmount - fee}, ${facts.today}, true),
          (${randomUUID()}, ${orgId}, 'simulated', 'SIMSET-DEMO-1', 'sim_pay_unknown_demo',
          ${250_000}, 4000, 720, 245280, ${facts.today}, true)`);
      await matchRow(
        tx,
        { orgId, userId: null },
        { id: settlementId, feePaise: fee - tax, taxPaise: tax },
        paymentId,
        now,
      );
      await recordAudit(tx, {
        orgId,
        actor: null,
        action: "provider_settlement.matched",
        entity: { type: "provider_settlement", id: settlementId },
        propertyId: facts.propertyId,
        after: { paymentId, recovered: false, feePaise: fee },
      });
    },
    database,
  );
  created += 1;

  // One pending claim from the demo resident, with a small PNG proof.
  if (facts.demoResidentId) {
    const storage = options.storage ?? (await import("../files")).getStorage();
    const key = newStorageKey(orgId);
    await storage.putObject({ key, body: PNG, contentType: "image/png" });
    await withTenant(
      { orgId },
      async (tx) => {
        const [doc] = await tx
          .insert(documents)
          .values({
            orgId,
            ownerType: "payment",
            ownerId: facts.demoResidentId!,
            kind: "payment_proof",
            storageKey: key,
            fileName: "upi-screenshot.png",
            contentType: "image/png",
            sizeBytes: PNG.length,
            status: "uploaded",
            uploadedAt: now,
          })
          .returning({ id: documents.id });
        const claimId = randomUUID();
        await tx.execute(sql`
          insert into payments (id, org_id, property_id, resident_id, method, status, amount_paise,
            received_on, reference, proof_document_id, proof_status, idempotency_key)
          values (${claimId}, ${orgId}, ${facts.propertyId}, ${facts.demoResidentId}, 'upi_offline',
            'pending', 150000, ${facts.today}, 'DEMO-CLAIM-0001', ${doc!.id}, 'pending',
            'demo-payments-claim')`);
        await recordAudit(tx, {
          orgId,
          actor: null,
          action: "payment.claimed",
          entity: { type: "payment", id: claimId },
          propertyId: facts.propertyId,
          after: { amountPaise: 150_000, method: "upi_offline", proofDocumentId: doc!.id },
        });
      },
      database,
    );
    created += 1;
  }
  return { paymentsCreated: created };
}
