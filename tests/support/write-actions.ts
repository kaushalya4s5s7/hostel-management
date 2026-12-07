import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage } from "@/server/files/local";
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  transferResident,
} from "@/server/allocation";
import type { Ctx } from "@/server/identity/ctx";
import { inviteStaff } from "@/server/identity/invitations";
import { changeMemberRole, revokeMember } from "@/server/identity/members";
import { setBedCondition } from "@/server/inventory/conditions";
import { archiveProperty, createProperty, updateProperty } from "@/server/inventory/properties";
import {
  addBeds,
  archiveBed,
  createRoom,
  setRateCard,
  upsertRoomType,
} from "@/server/inventory/rooms";
import { upsertBlock, upsertFloor } from "@/server/inventory/structure";
import { confirmUpload, requestUpload } from "@/server/residents/documents";
import { inviteResident } from "@/server/residents/invite";
import { createResident, updateResident } from "@/server/residents/residents";
import { setVerificationStatus } from "@/server/residents/verification";
import {
  addStayCharge,
  approveCorrection,
  archiveChargeTemplate,
  continueCycleRun,
  createAdjustment,
  endStayCharge,
  issueAdhocInvoice,
  previewCycleRun,
  rejectCorrection,
  setBillingSettings,
  startCycleRun,
  upsertChargeTemplate,
  voidInvoice,
} from "@/server/billing";
import { reviewPaymentProof, submitPaymentClaim } from "@/server/payments/claims";
import { startOnlinePayment } from "@/server/payments/online";
import { recordOfflinePayment } from "@/server/payments/record";
import { reversePayment } from "@/server/payments/reverse";
import { matchProviderSettlement, syncProviderSettlements } from "@/server/payments/settlements";
import {
  cancelImport,
  commitImport,
  confirmImportUpload,
  continueImport,
  requestImportUpload,
  runDryRun,
  setImportMapping,
  setRowResolutions,
} from "@/server/imports";
import { billDeps, clockOn, placeStay, runCycle } from "./billing";
import {
  confirmExpenseReceiptUpload,
  recordExpense,
  requestExpenseReceiptUpload,
  voidExpense,
} from "@/server/expenses";
import { csv, importDeps, RESIDENT_HEADER, validatedBatch } from "./imports";
import { database, deps, newOrg, newStaff, roomDeps, setSubscription, type Org } from "./inventory";

/**
 * The write actions of the merged code base, shared by the read-only sweep
 * (`tests/db/read-only.test.ts`) and the closed-organisation sweep (`tests/db/closure.test.ts`):
 * each must be refused with ORG_READ_ONLY and change no row once the organisation can't write.
 */
export const residentDeps = {
  database,
  storage: createLocalStorage({ dir: tmpdir(), secret: "test-only-secret-0123456789abcdef-lapse" }),
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: 1000 },
};
export const writeBase = { name: "Lapse House", address: "1 Test Road", mode: "pg" as const };

export interface WriteFixtures {
  org: Org;
  propertyId: string;
  roomTypeId: string;
  roomId: string;
  bedId: string;
  wardenMembershipId: string;
  residentId: string;
  stayId: string;
  spareBeds: string[];
  /** billing: a billed stay, a template, a charge and a correction waiting for approval. */
  billed: {
    invoiceId: string;
    templateId: string;
    stayChargeId: string;
    stayId: string;
    correctionId: string;
    runId: string;
    residentId: string;
    /** payments: a cash payment recorded while writes still worked. */
    paymentId: string;
  };
  /** dashboard-and-reports: an expense and a receipt upload not yet confirmed. */
  expense: { expenseId: string; pendingDocumentId: string };
  /** bulk-import: a validated residents batch. */
  importBatchId: string;
}

/** dashboard-and-reports: the deps of the expense services in the sweeps. */
const expenseDeps = {
  database,
  storage: residentDeps.storage,
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: 1000 },
};

async function bedsOf(org: Org): Promise<string[]> {
  return withTenant(
    { orgId: org.orgId },
    async (tx) =>
      (await tx.execute<{ id: string }>(sql`select id from beds order by code`)).rows.map(
        (row) => row.id,
      ),
    database,
  );
}

/** An organisation with a property, a room of beds, a warden, a resident and an expected arrival. */
export async function seedWriteFixtures(label: string): Promise<WriteFixtures> {
  const org = await newOrg(label);
  const base = writeBase;
  const { propertyId } = await createProperty(org.ownerCtx, { ...base, code: "LP-1" }, deps);
  const { roomTypeId } = await upsertRoomType(
    org.ownerCtx,
    { propertyId, name: "Dorm", capacity: 4 },
    roomDeps,
  );
  const { roomId } = (await createRoom(
    org.ownerCtx,
    { propertyId, number: "1", roomTypeId },
    roomDeps,
  )) as unknown as { roomId: string };
  const beds = await bedsOf(org);
  const bedId = beds[0]!;
  const wardenMembershipId = (await newStaff(org, "warden")).membershipId;
  const { residentId } = await createResident(
    org.ownerCtx,
    { fullName: "Lapse Resident", phone: "9876500001", email: "lapse.resident@example.com" },
    residentDeps,
  );
  const spareBeds = beds.slice(1);
  const { stayId } = await assignBed(
    org.ownerCtx,
    {
      residentId,
      bedId,
      startDate: "2099-01-01",
      monthlyRatePaise: 1000,
      depositPaise: 1000,
      billingCycle: "monthly",
      idempotencyKey: `lapse-key-${label}-0001`,
    },
    deps,
  );
  // billing: made while writes still work.
  await setSubscription(org, { status: "active", currentPeriodEnd: null });
  const person = await placeStay(org, { propertyId, bedId: spareBeds[2]!, from: "2027-01-01" });
  const run = await runCycle(org, org.ownerCtx, propertyId, "2027-01-01", clockOn("2027-01-01"));
  const [invoice] = (
    await withTenant(
      { orgId: org.orgId },
      (tx) => tx.execute<{ id: string }>(sql`select id from invoices where kind = 'cycle'`),
      database,
    )
  ).rows;
  const { templateId } = await upsertChargeTemplate(
    org.ownerCtx,
    { propertyId, name: "Lapse fee", kind: "fee", monthlyPaise: 10_000 },
    billDeps(),
  );
  const { stayChargeId } = await addStayCharge(
    org.ownerCtx,
    {
      stayId: person.stayId,
      templateId,
      effectiveFrom: "2027-02-01",
      idempotencyKey: "lapse-charge-0001",
    },
    billDeps(),
  );
  // payments-and-ledger: a payment recorded while writes still work.
  const recorded = await recordOfflinePayment(
    org.ownerCtx,
    {
      residentId: person.residentId,
      propertyId,
      amountPaise: 1000,
      method: "cash",
      receivedOn: "2027-01-01",
      idempotencyKey: "lapse-payment-0001",
    },
    billDeps(clockOn("2027-01-01")),
  );
  const waiting = await createAdjustment(
    org.ownerCtx,
    {
      invoiceId: invoice!.id,
      lineKind: "rent",
      amountPaise: 2_600_000,
      reason: "Big",
      idempotencyKey: "lapse-adjust-0001",
    },
    billDeps(),
  );
  if (waiting.status !== "pending_approval") throw new Error("expected pending");
  // dashboard-and-reports: an expense, and a receipt upload that is requested but not confirmed.
  const { expenseId } = await recordExpense(
    org.ownerCtx,
    {
      propertyId,
      category: "repairs",
      vendor: "Lapse Vendor",
      amountPaise: 10_000,
      spentOn: "2026-01-05",
      mode: "cash",
      idempotencyKey: "lapse-expense-0001",
    },
    expenseDeps,
  );
  const pending = await requestExpenseReceiptUpload(
    org.ownerCtx,
    { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: 10 },
    expenseDeps,
  );
  // bulk-import: a validated batch, made while writes still work.
  const importBatchId = await validatedBatch(org.ownerCtx, await importDeps(), {
    kind: "residents",
    propertyId,
    bytes: csv(RESIDENT_HEADER, [["Lapse Import", "9876500077", "", "", ""]]),
  });
  return {
    org,
    propertyId,
    roomTypeId,
    roomId,
    bedId,
    wardenMembershipId,
    residentId,
    stayId,
    spareBeds,
    billed: {
      invoiceId: invoice!.id,
      templateId,
      stayChargeId,
      stayId: person.stayId,
      correctionId: waiting.correctionId,
      runId: run.runId,
      residentId: person.residentId,
      paymentId: recorded.paymentId,
    },
    expense: { expenseId, pendingDocumentId: pending.documentId },
    importBatchId,
  };
}

/** Every write action, called as `ctx`, keyed by its name. */
export function writeActions(ctx: Ctx, f: WriteFixtures): Record<string, () => Promise<unknown>> {
  const {
    propertyId,
    roomTypeId,
    roomId,
    bedId,
    wardenMembershipId,
    residentId,
    stayId,
    spareBeds,
  } = f;
  const base = writeBase;
  return {
    createProperty: () => createProperty(ctx, { ...base, code: "LP-2" }, deps),
    updateProperty: () =>
      updateProperty(ctx, { ...base, code: "LP-1", propertyId, name: "Nope" }, deps),
    archiveProperty: () => archiveProperty(ctx, { propertyId, reason: "Closing" }, deps),
    upsertRoomType: () =>
      upsertRoomType(ctx, { propertyId, name: "Single", capacity: 1 }, roomDeps),
    setRateCard: () =>
      setRateCard(
        ctx,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 5000,
          depositRupees: 5000,
          effectiveFrom: "2030-01-01",
        },
        deps,
      ),
    createRoom: () => createRoom(ctx, { propertyId, number: "2", roomTypeId }, roomDeps),
    addBeds: () => addBeds(ctx, { propertyId, roomId, bedCodes: ["Z-1"] }, roomDeps),
    archiveBed: () => archiveBed(ctx, { bedId, reason: "Broken" }, deps),
    upsertBlock: () => upsertBlock(ctx, { propertyId, name: "Block A" }, deps),
    upsertFloor: () => upsertFloor(ctx, { propertyId, label: "Ground", level: 0 }, deps),
    setBedCondition: () =>
      setBedCondition(ctx, { bedId, condition: "blocked", reason: "Test" }, deps),
    inviteStaff: () => inviteStaff(ctx, { email: "late@lapse.example", role: "warden" }, {}),
    changeMemberRole: () =>
      changeMemberRole(ctx, { membershipId: wardenMembershipId, role: "accountant" }, {}),
    createResident: () =>
      createResident(ctx, { fullName: "New Person", phone: "9876500002" }, residentDeps),
    confirmDuplicate: () =>
      createResident(
        ctx,
        { fullName: "Lapse Resident", phone: "9876500001", confirmDuplicate: true },
        residentDeps,
      ),
    updateResident: () =>
      updateResident(ctx, { residentId, fullName: "Renamed", phone: "9876500001" }, residentDeps),
    requestUpload: () =>
      requestUpload(
        ctx,
        { residentId, kind: "photo", fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
        residentDeps,
      ),
    confirmUpload: () =>
      confirmUpload(ctx, { documentId: "00000000-0000-4000-8000-000000000000" }, residentDeps),
    setVerificationStatus: () =>
      setVerificationStatus(ctx, { residentId, status: "verified" }, residentDeps),
    inviteResident: () => inviteResident(ctx, { residentId }, residentDeps),
    revokeMember: () => revokeMember(ctx, { membershipId: wardenMembershipId, reason: "Left" }, {}),
    // feature 4 (allocation)
    holdBed: () =>
      holdBed(ctx, { residentId, bedId: spareBeds[0]!, startDate: "2099-01-01" }, deps),
    assignBed: () =>
      assignBed(
        ctx,
        {
          residentId,
          bedId: spareBeds[1]!,
          startDate: "2099-01-01",
          monthlyRatePaise: 1000,
          depositPaise: 1000,
          billingCycle: "monthly",
          idempotencyKey: "lapse-key-0002",
        },
        deps,
      ),
    cancelAllocation: () => cancelAllocation(ctx, { stayId, reason: "Late" }, deps),
    checkIn: () =>
      checkIn(
        ctx,
        { stayId, rulesAck: true, keysIssued: true, idempotencyKey: "lapse-key-0003" },
        deps,
      ),
    transferResident: () =>
      transferResident(
        ctx,
        { stayId, toBedId: spareBeds[2]!, reason: "Late", idempotencyKey: "lapse-key-0004" },
        deps,
      ),
    ...billingWrites(ctx, f),
    ...paymentWrites(ctx, f),
  };
}

/** billing: every billing write (the preview and the poll are `billing.run` writes). */
function billingWrites(ctx: Ctx, f: WriteFixtures): Record<string, () => Promise<unknown>> {
  const { propertyId, billed } = f;
  const lapse = billDeps(clockOn("2027-01-20"));
  return {
    setBillingSettings: () => setBillingSettings(ctx, { propertyId, cycleStartMonth: 7 }, lapse),
    previewCycleRun: () => previewCycleRun(ctx, { propertyId, periodStart: "2027-02-01" }, lapse),
    startCycleRun: () => startCycleRun(ctx, { propertyId, periodStart: "2027-02-01" }, lapse),
    continueCycleRun: () => continueCycleRun(ctx, { runId: billed.runId }, lapse),
    upsertChargeTemplate: () =>
      upsertChargeTemplate(
        ctx,
        { propertyId, name: "New fee", kind: "fee", monthlyPaise: 100 },
        lapse,
      ),
    archiveChargeTemplate: () =>
      archiveChargeTemplate(ctx, { templateId: billed.templateId }, lapse),
    addStayCharge: () =>
      addStayCharge(
        ctx,
        {
          stayId: billed.stayId,
          kind: "fee",
          description: "Late",
          monthlyPaise: 100,
          effectiveFrom: "2027-03-01",
          idempotencyKey: "lapse-charge-0002",
        },
        lapse,
      ),
    endStayCharge: () =>
      endStayCharge(ctx, { stayChargeId: billed.stayChargeId, effectiveTo: "2027-06-01" }, lapse),
    issueAdhocInvoice: () =>
      issueAdhocInvoice(
        ctx,
        {
          residentId: billed.residentId,
          propertyId,
          dueDate: "2027-02-01",
          lines: [{ kind: "fee", description: "Late", amountPaise: 100 }],
          idempotencyKey: "lapse-adhoc-0001",
        },
        lapse,
      ),
    createAdjustment: () =>
      createAdjustment(
        ctx,
        {
          invoiceId: billed.invoiceId,
          lineKind: "rent",
          amountPaise: -100,
          reason: "Late",
          idempotencyKey: "lapse-adjust-0002",
        },
        lapse,
      ),
    voidInvoice: () => voidInvoice(ctx, { invoiceId: billed.invoiceId, reason: "Late" }, lapse),
    approveCorrection: () => approveCorrection(ctx, { correctionId: billed.correctionId }, lapse),
    rejectCorrection: () =>
      rejectCorrection(ctx, { correctionId: billed.correctionId, reason: "Late" }, lapse),
    // dashboard-and-reports
    recordExpense: () =>
      recordExpense(
        ctx,
        {
          propertyId,
          category: "repairs",
          vendor: "Late Vendor",
          amountPaise: 100,
          spentOn: "2026-01-06",
          mode: "cash",
          idempotencyKey: "lapse-expense-0002",
        },
        expenseDeps,
      ),
    voidExpense: () =>
      voidExpense(ctx, { expenseId: f.expense.expenseId, reason: "Late" }, expenseDeps),
    requestExpenseReceiptUpload: () =>
      requestExpenseReceiptUpload(
        ctx,
        {
          expenseId: f.expense.expenseId,
          fileName: "r.png",
          contentType: "image/png",
          sizeBytes: 10,
        },
        expenseDeps,
      ),
    confirmExpenseReceiptUpload: () =>
      confirmExpenseReceiptUpload(ctx, { documentId: f.expense.pendingDocumentId }, expenseDeps),
    // bulk-import
    requestImportUpload: async () =>
      requestImportUpload(
        ctx,
        { kind: "residents", propertyId, fileName: "a.csv", contentType: "text/csv", sizeBytes: 5 },
        await importDeps(),
      ),
    confirmImportUpload: async () =>
      confirmImportUpload(ctx, { batchId: f.importBatchId }, await importDeps()),
    setImportMapping: async () =>
      setImportMapping(ctx, { batchId: f.importBatchId, mapping: {} }, await importDeps()),
    runDryRun: async () => runDryRun(ctx, { batchId: f.importBatchId }, await importDeps()),
    setRowResolutions: async () =>
      setRowResolutions(ctx, { batchId: f.importBatchId, all: "skip" }, await importDeps()),
    commitImport: async () => commitImport(ctx, { batchId: f.importBatchId }, await importDeps()),
    cancelImport: async () => cancelImport(ctx, { batchId: f.importBatchId }, await importDeps()),
    continueImport: async () =>
      continueImport(ctx, { batchId: f.importBatchId }, await importDeps()),
  };
}

/** payments-and-ledger: every payment write, refused before anything is read. */
function paymentWrites(ctx: Ctx, f: WriteFixtures): Record<string, () => Promise<unknown>> {
  const { propertyId, billed } = f;
  const lapse = billDeps(clockOn("2027-01-20"));
  const none = "00000000-0000-4000-8000-000000000000";
  return {
    recordOfflinePayment: () =>
      recordOfflinePayment(
        ctx,
        {
          residentId: billed.residentId,
          propertyId,
          amountPaise: 100,
          method: "cash",
          receivedOn: "2027-01-02",
          idempotencyKey: "lapse-payment-0002",
        },
        lapse,
      ),
    reversePayment: () =>
      reversePayment(ctx, { paymentId: billed.paymentId, reason: "Late" }, lapse),
    startOnlinePayment: () =>
      startOnlinePayment(
        ctx,
        { idempotencyKey: "lapse-online-0001" },
        { ...lapse, limits: { ...lapse.limits, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 } },
      ),
    submitPaymentClaim: () =>
      submitPaymentClaim(
        ctx,
        {
          amountPaise: 100,
          method: "cash",
          paidOn: "2027-01-02",
          proofDocumentId: none,
          idempotencyKey: "lapse-claim-0001",
        },
        { ...lapse, limits: { ...lapse.limits, PAYMENT_CLAIMS_MAX_PENDING: 3 } },
      ),
    reviewPaymentProof: () =>
      reviewPaymentProof(ctx, { paymentId: none, decision: "accept" }, lapse),
    syncProviderSettlements: () =>
      syncProviderSettlements(ctx, { from: "2027-01-10", to: "2027-01-12" }, lapse),
    matchProviderSettlement: () =>
      matchProviderSettlement(ctx, { settlementId: none, paymentId: billed.paymentId }, lapse),
  };
}
