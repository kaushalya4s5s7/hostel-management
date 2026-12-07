import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { recordAudit } from "@/server/audit/record";
import { postTransaction } from "@/server/ledger";
import { submitNotice } from "@/server/settlement";
import {
  addStayCharge,
  createAdjustment,
  setBillingSettings,
  upsertChargeTemplate,
} from "@/server/billing";
import { csv, importDeps, RESIDENT_HEADER, validatedBatch } from "./imports";
import { publishAnnouncement } from "@/server/communications/announcements";
import { sendAnnouncementEmails } from "@/server/communications/deliveries";
import { setNotificationPreference } from "@/server/communications/preferences";
import { scheduleAnnouncement } from "@/server/communications/scheduled";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { recordOfflinePayment } from "@/server/payments/record";
import { billDeps, clockOn, runCycle } from "./billing";
import { commsDeps } from "./communications";
import { database, newOrg, newStaff, next, setSubscription, type Org } from "./inventory";

/**
 * A full organisation for the export and purge tests (subscriptions part 2): a row in every
 * registered table, with letter-only canary values in every personal column (R51), so a test
 * can search the whole database for them. Rows go in through `app_rw` and RLS, like the app's
 * own writes. Storage objects are created by the test (it owns the storage backend).
 */

/** Letters only (R51: a digit or hyphen could collide with ids and dates). */
export function letters(length = 10): string {
  return Array.from(randomBytes(length), (byte) => String.fromCharCode(97 + (byte % 26))).join("");
}

export interface Canaries {
  /** The shared stem every text canary starts with. */
  stem: string;
  /** Digits only, valid E.164: a phone number can't hold letters. */
  phone: string;
  emergencyPhone: string;
  /** Every text canary, for scanning. */
  words: string[];
}

/** Values of columns that are never exported (keys, hashes); not personal, so not canaries. */
export interface OmittedValues {
  idempotencyKey: string;
  checkInKey: string;
  tokenHash: string;
}

export interface OrgData {
  org: Org;
  canaries: Canaries;
  omitted: OmittedValues;
  propertyId: string;
  residentId: string;
  ticketId: string;
  documentId: string;
  documentKey: string;
  invitationEmail: string;
  staff: { userId: string; membershipId: string };
  operatorUserId: string;
}

function digits(length: number): string {
  return Array.from(randomBytes(length), (byte) => String(byte % 10)).join("");
}

/**
 * Seeds `label`'s organisation. `formula` becomes the resident's name when given (AC2's
 * `=HYPERLINK(...)` cell); otherwise a non-ASCII name.
 */
export async function seedOrgData(
  label: string,
  options: { formula?: boolean } = {},
): Promise<OrgData> {
  const org = await newOrg(label);
  const stem = letters(12);
  const omitted: OmittedValues = {
    idempotencyKey: `idem-${letters(14)}`,
    checkInKey: `checkin-${letters(14)}`,
    tokenHash: `hash-${letters(14)}-${randomUUID()}`,
  };
  const w = (field: string) => `${stem}${field}`;
  const canaries: Canaries = {
    stem,
    phone: `+9199${digits(8)}`,
    emergencyPhone: `+9188${digits(8)}`,
    words: [],
  };
  const text = (field: string) => {
    const value = w(field);
    canaries.words.push(value);
    return value;
  };
  const staff = await newStaff(org, "warden");
  const operatorUserId = `operator-${letters(8)}-${next()}`;
  await database.insert(schema.user).values({
    id: operatorUserId,
    name: operatorUserId,
    email: `${operatorUserId}@operators.example`,
    emailVerified: true,
  });
  const documentKey = `org/${org.orgId}/${randomUUID()}`;
  const invitationEmail = `${text("invite")}@canary.example`;
  const residentName = options.formula
    ? `=HYPERLINK("https://evil.example","${text("resident")}")`
    : `Zoë Ñandú ${text("resident")}`;

  const ids = await withTenant(
    org,
    async (tx) => {
      const [property] = await tx
        .insert(schema.properties)
        .values({
          orgId: org.orgId,
          code: `P${next()}`,
          name: text("propertyname"),
          address: text("propertyaddress"),
          mode: "pg",
        })
        .returning({ id: schema.properties.id });
      const propertyId = property!.id;
      const [block] = await tx
        .insert(schema.blocks)
        .values({ orgId: org.orgId, propertyId, name: "North" })
        .returning({ id: schema.blocks.id });
      const [floor] = await tx
        .insert(schema.floors)
        .values({ orgId: org.orgId, propertyId, label: "Ground", level: 0 })
        .returning({ id: schema.floors.id });
      const [roomType] = await tx
        .insert(schema.roomTypes)
        .values({ orgId: org.orgId, propertyId, name: "Double", capacity: 2, amenities: ["fan"] })
        .returning({ id: schema.roomTypes.id });
      await tx.insert(schema.rateCards).values({
        orgId: org.orgId,
        roomTypeId: roomType!.id,
        monthlyPaise: 650_000,
        depositPaise: 1_300_000,
        effectiveFrom: "2026-01-01",
      });
      const [room] = await tx
        .insert(schema.rooms)
        .values({
          orgId: org.orgId,
          propertyId,
          blockId: block!.id,
          floorId: floor!.id,
          roomTypeId: roomType!.id,
          number: "101",
        })
        .returning({ id: schema.rooms.id });
      const [bed] = await tx
        .insert(schema.beds)
        .values({ orgId: org.orgId, propertyId, roomId: room!.id, code: "A" })
        .returning({ id: schema.beds.id });
      await tx.insert(schema.membershipProperties).values({
        orgId: org.orgId,
        membershipId: staff.membershipId,
        propertyId,
      });

      const [resident] = await tx
        .insert(schema.residents)
        .values({
          orgId: org.orgId,
          fullName: residentName,
          nameNormalized: w("resident"),
          email: `${text("email")}@canary.example`,
          phoneE164: canaries.phone,
          emergencyName: text("emergencyname"),
          emergencyPhoneE164: canaries.emergencyPhone,
          emergencyRelation: text("emergencyrelation"),
          idDocType: "passport",
          idDocLast4: "wxyz",
          preferredPropertyId: propertyId,
          notes: text("notes"),
          verificationReason: text("verificationreason"),
        })
        .returning({ id: schema.residents.id });
      canaries.words.push(w("resident"));
      const residentId = resident!.id;
      const [document] = await tx
        .insert(schema.documents)
        .values({
          orgId: org.orgId,
          ownerType: "resident",
          ownerId: residentId,
          kind: "id_proof",
          storageKey: documentKey,
          fileName: `${text("file")}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 1234,
          status: "uploaded",
          uploadedBy: org.ownerId,
          uploadedAt: new Date(),
        })
        .returning({ id: schema.documents.id });
      await tx.insert(schema.stays).values({
        orgId: org.orgId,
        propertyId,
        residentId,
        bedId: bed!.id,
        kind: "stay",
        status: "active",
        period: "[2026-12-07,)",
        monthlyRatePaise: 650_000,
        depositPaise: 1_300_000,
        billingCycle: "monthly",
        billingStart: "2026-12-07",
        checkedInAt: new Date(),
        transferReason: text("transferreason"),
        cancelReason: text("cancelreason"),
        idempotencyKey: omitted.idempotencyKey,
        checkInKey: omitted.checkInKey,
        createdBy: org.ownerId,
      });
      const [ticket] = await tx
        .insert(schema.tickets)
        .values({
          orgId: org.orgId,
          propertyId,
          roomId: room!.id,
          bedId: bed!.id,
          residentId,
          raisedByUserId: org.ownerId,
          raisedByRole: "owner",
          category: "plumbing",
          title: text("tickettitle"),
          description: text("ticketdescription"),
          locationNote: text("ticketlocation"),
          idempotencyKey: randomUUID(),
        })
        .returning({ id: schema.tickets.id });
      await tx.execute(
        sql`insert into ticket_events (org_id, ticket_id, type, note, actor_user_id, actor_role)
            values (${org.orgId}, ${ticket!.id}, 'created', ${text("eventnote")}, ${org.ownerId}, 'owner')`,
      );
      await tx.insert(schema.tasks).values({
        orgId: org.orgId,
        propertyId,
        title: text("tasktitle"),
        details: text("taskdetails"),
        assigneeMembershipId: staff.membershipId,
        dueOn: "2026-12-20",
        createdByUserId: org.ownerId,
        idempotencyKey: randomUUID(),
      });
      const [supportCase] = await tx
        .insert(schema.supportCases)
        .values({ orgId: org.orgId, subject: text("casesubject"), openedBy: org.ownerId })
        .returning({ id: schema.supportCases.id });
      await tx.insert(schema.supportMessages).values({
        orgId: org.orgId,
        caseId: supportCase!.id,
        authorUserId: org.ownerId,
        authorKind: "customer",
        body: text("messagebody"),
      });
      await tx.insert(schema.supportAccessGrants).values({
        orgId: org.orgId,
        operatorUserId,
        grantedBy: org.ownerId,
        reason: text("grantreason"),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      await tx.insert(schema.invitations).values({
        orgId: org.orgId,
        email: invitationEmail,
        role: "warden",
        tokenHash: omitted.tokenHash,
        invitedBy: org.ownerId,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      await recordAudit(tx, {
        orgId: org.orgId,
        actor: { userId: org.ownerId, role: "owner" },
        action: "test.seeded",
        entity: { type: "organization", id: org.orgId },
        reason: text("auditreason"),
      });
      return { propertyId, residentId, ticketId: ticket!.id, documentId: document!.id };
    },
    database,
  );
  canaries.words.push(canaries.stem);

  await seedBillingAndCommunications(org, ids, text);
  // dashboard-and-reports
  await seedExpenses(org, ids, text);

  return {
    org,
    canaries,
    omitted,
    ...ids,
    documentKey,
    invitationEmail,
    staff: { userId: staff.userId, membershipId: staff.membershipId },
    operatorUserId,
  };
}

/**
 * Rows in the billing, ledger and communications tables, through the real services (the
 * resident's stay is already in place). Canaries go only into personal columns of tables the
 * registry anonymises (`invoice_corrections.reason`, `stay_charges.description`). The retained
 * tables (invoices, announcements, notifications ...) get no canary of their own; the invoice
 * snapshot copies the resident's name, which is the recorded limit (KD102).
 */
async function seedBillingAndCommunications(
  org: Org,
  ids: { propertyId: string; residentId: string },
  text: (field: string) => string,
): Promise<void> {
  const ctx = org.ownerCtx;
  const deps = billDeps(clockOn("2026-12-07"));
  await setSubscription(org, { status: "active", currentPeriodEnd: null });

  // billing_settings, charge_templates
  await setBillingSettings(ctx, { propertyId: ids.propertyId, cycleStartMonth: 4 }, deps);
  await upsertChargeTemplate(
    ctx,
    { propertyId: ids.propertyId, name: "Laundry", kind: "extra", monthlyPaise: 50_000 },
    deps,
  );

  // cycle_runs, invoices, invoice_lines, ledger_transactions, ledger_entries, invoice_sequences, jobs
  await runCycle(org, ctx, ids.propertyId, "2026-12-01", deps.clock);
  const invoice = await firstId(org, "invoices where kind = 'cycle'");
  // payments-and-ledger: payments, payment_allocations, receipt_sequences
  await recordOfflinePayment(
    ctx,
    {
      residentId: ids.residentId,
      propertyId: ids.propertyId,
      amountPaise: 100_000,
      method: "cash",
      receivedOn: "2026-12-07",
      idempotencyKey: randomUUID(),
    },
    deps,
  );
  // payment_events: a pending online payment and one logged provider event for it
  const onlineId = randomUUID();
  await withTenant(
    org,
    async (tx) => {
      await tx.execute(sql`
        insert into payments (id, org_id, property_id, resident_id, method, provider, status,
          amount_paise, expires_at, idempotency_key)
        values (${onlineId}, ${org.orgId}, ${ids.propertyId}, ${ids.residentId}, 'online',
          'simulated', 'pending', 5000, now() + interval '1 day', ${randomUUID()})`);
      await tx.execute(sql`
        insert into payment_events (org_id, provider, event_id, kind, payment_id, body_sha256, outcome)
        values (${org.orgId}, 'simulated', ${`evt_${randomUUID()}`}, 'failed', ${onlineId},
          ${"0".repeat(64)}, 'no_change')`);
    },
    database,
  );
  // provider_settlements: a stored row naming the organisation, matched to nothing
  await withTenant(
    org,
    (tx) =>
      tx.execute(sql`
        insert into provider_settlements (org_id, provider, settlement_ref, provider_payment_id,
          gross_paise, fee_paise, tax_paise, net_paise, settled_on, notes_org)
        values (${org.orgId}, 'simulated', 'SIMSET-2026-12-09', ${`pay_${randomUUID()}`}, 5000, 80,
          14, 4906, '2026-12-09', true)`),
    database,
  );
  // Above the approval threshold, so the correction stays pending: invoice_corrections.
  await createAdjustment(
    ctx,
    {
      invoiceId: invoice,
      lineKind: "rent",
      amountPaise: 3_000_000,
      reason: text("correctionreason"),
      idempotencyKey: randomUUID(),
    },
    deps,
  );

  // stay_charges (added after the cycle, so no invoice line copies its description)
  const stay = await firstId(org, "stays");
  await addStayCharge(
    ctx,
    {
      stayId: stay,
      kind: "extra",
      description: text("staychargedescription"),
      monthlyPaise: 20_000,
      effectiveFrom: "2027-01-01",
      idempotencyKey: randomUUID(),
    },
    deps,
  );

  // announcements, announcement_properties, notifications, email_deliveries (the warden is the
  // audience; the address is masked and holds no canary)
  const published = await publishAnnouncement(
    ctx,
    {
      propertyIds: [ids.propertyId],
      roles: ["warden"],
      title: "Water is off",
      body: "Water is off from 10 to 2.",
      urgent: false,
      idempotencyKey: randomUUID(),
    } as Parameters<typeof publishAnnouncement>[1],
    commsDeps,
  );
  await sendAnnouncementEmails(
    ctx,
    { announcementId: published.announcementId },
    { ...commsDeps, deliver: async () => ({ ok: true, providerMessageId: "seed" }) },
  );

  // scheduled_announcements (communications part 2)
  await scheduleAnnouncement(
    ctx,
    {
      propertyIds: [ids.propertyId],
      roles: ["warden"],
      title: "Scheduled notice",
      body: "Scheduled body.",
      urgent: false,
      idempotencyKey: randomUUID(),
      publishAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    },
    commsDeps,
  );

  // notification_preferences
  await setNotificationPreference(
    ctx,
    { kind: "announcement", channel: "email", enabled: false },
    commsDeps,
  );

  // checkout-and-settlement: notices (retained, so no canary in its free text)
  await submitNotice(
    ctx,
    { stayId: stay, reason: "Moving out", idempotencyKey: randomUUID() },
    { database },
  );
  // The notice moved the resident to `notice`; the purge tests read the seeded resident as is.
  await withTenant(
    org,
    (tx) => tx.execute(sql`update residents set status = 'prospect' where status = 'notice'`),
    database,
  );

  // checkout-and-settlement: settlements, settlement_deductions and refunds, planted straight in
  // (the services need an exited stay, which the purge tests don't want); retained, so no canary
  await withTenant(
    org,
    async (tx) => {
      const [made] = (
        await tx.execute<{ id: string }>(
          sql`insert into settlements (org_id, property_id, stay_id, resident_id, created_by)
              select org_id, property_id, id, resident_id, ${org.ownerId} from stays
               where id = ${stay} returning id`,
        )
      ).rows;
      const settlementId = made!.id;
      await tx.execute(
        sql`insert into settlement_deductions (org_id, settlement_id, category, description, amount_paise, position)
            values (${org.orgId}, ${settlementId}, 'damage', 'Chair', 50000, 0)`,
      );
      const [resident] = (
        await tx.execute<{ resident_id: string }>(
          sql`select resident_id from settlements where id = ${settlementId}`,
        )
      ).rows;
      const post = (
        type: "deposit" | "payment" | "settlement" | "refund",
        entries: [string, number][],
      ) =>
        postTransaction(tx, {
          orgId: org.orgId,
          residentId: resident!.resident_id,
          type,
          source: { type: "settlement", id: settlementId },
          createdBy: null,
          entries: entries.map(([account, amountPaise]) => ({
            account: account as "receivable",
            amountPaise,
          })),
        });
      await post("deposit", [
        ["receivable", 100_000],
        ["deposit_liability", -100_000],
      ]);
      await post("payment", [
        ["cash_clearing", 100_000],
        ["receivable", -100_000],
      ]);
      await post("settlement", [
        ["deposit_liability", 50_000],
        ["revenue_deductions", -50_000],
      ]);
      const refundTx = await post("refund", [
        ["deposit_liability", 50_000],
        ["cash_clearing", -50_000],
      ]);
      await tx.execute(
        sql`update settlements set status = 'pending_approval' where id = ${settlementId}`,
      );
      await tx.execute(
        sql`update settlements set status = 'approved', deposit_held_paise = 100000,
                   deductions_paise = 50000, dues_offset_paise = 0, credit_due_paise = 0,
                   refundable_paise = 50000, remaining_dues_paise = 0,
                   approved_by = ${org.ownerId}, approved_at = now() where id = ${settlementId}`,
      );
      await tx.execute(
        sql`insert into refunds (org_id, settlement_id, amount_paise, method, paid_on, recorded_by,
                                 recorded_role, ledger_transaction_id, idempotency_key)
            values (${org.orgId}, ${settlementId}, 50000, 'cash', '2026-12-07', ${org.ownerId},
                    'owner', ${refundTx}, ${randomUUID()})`,
      );
      await tx.execute(sql`update settlements set status = 'refunded' where id = ${settlementId}`);
    },
    database,
  );

  // bulk-import: import_batches and import_rows (a validated batch; its raw cells carry a
  // canary, and the row is invalid so no resident or audit row repeats the name)
  await validatedBatch(ctx, await importDeps(), {
    kind: "residents",
    propertyId: ids.propertyId,
    fileName: "people.csv",
    bytes: csv(RESIDENT_HEADER, [[text("importrow"), "123", "", "", ""]]),
  });
}

/** The id of the organisation's first row of `from` (a table and an optional where clause). */
async function firstId(org: Org, from: string): Promise<string> {
  return withTenant(
    org,
    async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql.raw(`select id from ${from} order by id limit 1`),
      );
      if (!rows[0]) throw new Error(`seed: no row in ${from}`);
      return rows[0].id;
    },
    database,
  );
}

/* ===== dashboard-and-reports (appended) ===== */

/**
 * An expense with canaries in its two personal columns (`vendor`, `description`), which purge
 * anonymises; the retry key is an omitted column.
 */
async function seedExpenses(
  org: Org,
  ids: { propertyId: string },
  text: (field: string) => string,
): Promise<void> {
  await withTenant(
    org,
    (tx) =>
      tx.insert(schema.expenses).values({
        orgId: org.orgId,
        propertyId: ids.propertyId,
        category: "repairs",
        vendor: text("expensevendor"),
        description: text("expensedescription"),
        amountPaise: 250_000,
        spentOn: "2026-12-05",
        mode: "upi",
        recordedBy: org.ownerId,
        idempotencyKey: randomUUID(),
      }),
    database,
  );
}
