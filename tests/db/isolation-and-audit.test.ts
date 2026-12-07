import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { fakeClock } from "@/server/adapters/clock";
import { AUDIT_ACTIONS } from "@/server/audit/actions";
import { AppError } from "@/server/errors";
import { createAuth } from "@/server/identity/auth";
import { resolvePortalCtx, resolveCtx, type Ctx } from "@/server/identity/ctx";
import {
  acceptInvitation,
  inviteStaff,
  resendInvitation,
  revokeInvitation,
  type InvitationDeps,
  type InvitationMail,
} from "@/server/identity/invitations";
import {
  changeMemberRole,
  revokeMember,
  setMemberProperties,
  switchActiveRole,
  type MemberDeps,
} from "@/server/identity/members";
import { recordMfaChange } from "@/server/identity/mfa";
import {
  archiveProperty,
  createProperty,
  getProperty,
  updateProperty,
} from "@/server/inventory/properties";
import {
  addBeds,
  archiveBed,
  createRoom,
  currentRate,
  listRooms,
  listRoomTypes,
  setRateCard,
  upsertRoomType,
} from "@/server/inventory/rooms";
import { boardFor } from "@/server/inventory/board";
// --- track A (residents) ---
import { createResident, updateResident } from "@/server/residents/residents";
import { resetDemo } from "@/server/demo";
import { seedDemo } from "@/server/identity/demo";
import { createLocalStorage } from "@/server/files/local";
import { authorizeDownload, confirmUpload, requestUpload } from "@/server/residents/documents";
import { setVerificationStatus } from "@/server/residents/verification";
import { inviteResident, type ResidentInvitationMail } from "@/server/residents/invite";
import { saveOnboardingStep, updateOwnProfile } from "@/server/residents/onboarding";
// --- end track A ---
// feature 4 (allocation)
import {
  assignBed,
  cancelAllocation,
  checkIn,
  holdBed,
  transferResident,
} from "@/server/allocation";
// --- end feature 4 (allocation) ---
// feature 8 (maintenance)
import { listAssignees } from "@/server/maintenance/assignees";
import {
  authorizeTicketPhotoDownload,
  confirmTicketPhotoUpload,
  requestTicketPhotoUpload,
} from "@/server/maintenance/photos";
import { createTask, listTasks, updateTask } from "@/server/maintenance/tasks";
import { createTicket, getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  assignTicket,
  closeTicket,
  confirmResolution,
  reopenTicket,
  setTicketPriority,
  updateTicketStatus,
} from "@/server/maintenance/workflow";
// communications
import {
  getAnnouncement,
  listAnnouncements,
  publishAnnouncement,
} from "@/server/communications/announcements";
import { previewAudience } from "@/server/communications/audience";
import {
  deliverySummary,
  listFailures,
  retryFailedEmails,
  sendAnnouncementEmails,
} from "@/server/communications/deliveries";
import {
  getNotification,
  listInbox,
  markNotificationsRead,
  unreadCount,
} from "@/server/communications/inbox";
import { setNotificationPreference } from "@/server/communications/preferences";
import {
  listReminderFailures,
  reminderLog,
  retryReminderEmails,
} from "@/server/communications/reminder-log";
import {
  cancelScheduledAnnouncement,
  listScheduledAnnouncements,
  scheduleAnnouncement,
} from "@/server/communications/scheduled";
import { setBedCondition } from "@/server/inventory/conditions";
import { listStructure, upsertBlock, upsertFloor } from "@/server/inventory/structure";
import { changePlan, extendTrial, recordRenewal, setSubscriptionStatus } from "@/server/platform";
import { endSession } from "@/server/identity/sessions";
import {
  grantSupportAccess,
  openCase,
  platformReply,
  recordSupportAccess,
  replyToCase,
  revokeSupportAccess,
  setCaseStatus,
} from "@/server/support";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { previewAllocation } from "@/server/payments/queries";
import { recordOfflinePayment } from "@/server/payments/record";
import { reversePayment } from "@/server/payments/reverse";
import {
  authorizeProofDownload,
  confirmProofUpload,
  reviewPaymentProof,
  submitPaymentClaim,
} from "@/server/payments/claims";
import { matchProviderSettlement, syncProviderSettlements } from "@/server/payments/settlements";
import { claim, claimFixture, uploadProof } from "../support/payments-claims";
import { getPayment } from "@/server/payments/queries";
import { getOwnPayment } from "@/server/payments/portal";
import { receiptPdfUrl } from "@/server/payments/receipt-url";
import { residentStatement } from "@/server/payments/statement";
import { adhoc, pay, payResident, paySite, pendingOnline } from "../support/payments";
import { fakeProvider } from "../support/payments-provider";
import { startOnlinePayment } from "@/server/payments/online";
// subscriptions part 2
import { exportDownload, requestOrgExport } from "@/server/export/service";
import { reopenOrganisation, requestClosure } from "@/server/subscriptions";
import { purgeOrganisation } from "@/server/platform";
import { adminDatabaseUrl, appDatabaseUrl } from "../support/database";
// checkout-and-settlement
import {
  approveSettlement,
  confirmExit,
  confirmSettlementEvidenceUpload,
  disputeSettlement,
  prepareSettlement,
  recordRefund,
  requestSettlementEvidenceUpload,
  returnSettlement,
  submitNotice,
  submitSettlement,
  withdrawNotice,
} from "@/server/settlement";
import { postTransaction } from "@/server/ledger";
// billing
import {
  addStayCharge,
  approveCorrection,
  archiveChargeTemplate,
  continueCycleRun,
  createAdjustment,
  endStayCharge,
  getInvoice,
  getOwnInvoice,
  invoicePdfUrl,
  issueAdhocInvoice,
  upsertChargeTemplate,
  getRun,
  listInvoices,
  previewCycleRun,
  rejectCorrection,
  setBillingSettings,
  startCycleRun,
  voidInvoice,
} from "@/server/billing";
import { runJobs } from "@/server/jobs";
import {
  billDeps,
  billingSite,
  clockOn,
  invoicesOf,
  placeStay,
  runCycle,
} from "../support/billing";
import { newStaff } from "../support/inventory";
// communications part 2
import { addResident, insertInvoice } from "../support/communications";
import { setSubscription } from "../support/inventory";
// dashboard-and-reports
import {
  confirmExpenseReceiptUpload,
  recordExpense,
  requestExpenseReceiptUpload,
  voidExpense,
} from "@/server/expenses";
import { authorizeExpenseReceiptDownload } from "@/server/expenses";
import { authorizeExportDownload, requestExport } from "@/server/reports";
// bulk-import
import {
  commitImport,
  confirmImportUpload,
  cancelImport,
  continueImport,
  requestImportUpload,
  setRowResolutions,
  runDryRun,
  setImportMapping,
} from "@/server/imports";
import {
  csv as importCsv,
  importDeps as makeImportDeps,
  RESIDENT_HEADER,
  upload as importUpload,
  validatedBatch,
  work as importWork,
} from "../support/imports";
import { newBigOrg, newProperty } from "../support/allocation";

/**
 * The isolation and audit sweep of identity-and-access (ticket 11).
 *
 * AC15: every server action of the feature is listed below with how it can be pointed at
 * another organisation; a user of org A calling each with org B's ids gets `NOT_FOUND` (or the
 * token's own "unknown" answer) and org B is unchanged. A scan of `src/app` fails when a new
 * server action has no entry, so the list can't fall behind.
 *
 * AC20: every audited mutation of the spec's Audit list writes exactly one row (per
 * organisation, for the user-level ones) with actor, organisation, action, entity, the reason
 * where one is required, and the request id; then a scan of every audit row in the database
 * finds no password hash, session token, invitation token or hash, or TOTP secret.
 */
const request = vi.hoisted(() => ({ id: "req-sweep-0" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": request.id }),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

const pool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const database = drizzle({ client: pool, schema });

const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-sweep",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  APP_ENV: "test" as const,
  OTP_VALID_MINUTES: 10,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 1000,
  MFA_MAX_FAILURES: 10,
  MFA_LOCKOUT_MINUTES: 15,
};
const silent = createLogger({ level: "silent" });
const auth = createAuth({ database, config, sendCode: async () => {}, logger: silent });

const run = randomUUID().slice(0, 8);
const PASSWORD = "blue mango rides daily";
// Never before the real time: a job enqueued with the database's now() would not be due yet
// (the fixed 10:00Z clock made report_export.downloaded fail after 15:30 IST, retro R79).
const clock = fakeClock(
  new Date(Math.max(Date.now() + 60_000, Date.parse("2026-12-07T10:00:00Z"))).toISOString(),
);

const sent: InvitationMail[] = [];
const invitationDeps: InvitationDeps = {
  database,
  clock,
  auth,
  limits: {
    INVITATION_VALID_DAYS: 7,
    INVITE_ACCEPT_MAX_ATTEMPTS: 1000,
    INVITE_ACCEPT_WINDOW_MINUTES: 15,
    PRIVILEGED_SESSION_HOURS: 12,
  },
  deliver: async (mail) => {
    sent.push(mail);
    return true;
  },
};
const memberDeps: MemberDeps = {
  database,
  clock,
  logger: silent,
  limits: { PRIVILEGED_SESSION_HOURS: 12 },
};

const inventoryDeps = { database, limits: { MAX_BEDS_PER_ROOM: 20 } };
// --- track A (residents) ---
const storage = createLocalStorage({
  dir: mkdtempSync(join(tmpdir(), "hostel-sweep-")),
  secret: "test-only-secret-0123456789abcdef-sweep",
});
const residentDeps = {
  database,
  storage,
  limits: { PAGE_SIZE: 20, MAX_PAGE_SIZE: 100, MAX_UPLOAD_BYTES: 5_242_880 },
};
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
// subscriptions part 2: the organisation export. `storage` is wrapped so a test can change the
// request id between the export's first transaction and the later ones (each audit case then
// sees the one row it is about).
const closureDeps = { database, clock, limits: { CLOSURE_RETENTION_DAYS: 30 } };
const exportRequestIds = { first: "" };
const exportDeps = {
  database,
  clock,
  logger: silent,
  limits: {
    ORG_EXPORT_MAX_ROWS: 500_000,
    ORG_EXPORT_BUDGET_SECONDS: 40,
    ORG_EXPORT_MAX_PER_DAY: 1000,
    ORG_EXPORT_KEEP_DAYS: 7,
  },
  storage: {
    ...storage,
    writeObject: async (key: string, contentType: string) => {
      exportRequestIds.first = request.id;
      request.id = `req-sweep-${run}-export-${next()}`;
      return storage.writeObject(key, contentType);
    },
  },
};

const importSweepDeps = { database, storage, limits: { IMPORT_MAX_BYTES: 5_242_880 } };

const residentMails: ResidentInvitationMail[] = [];
const inviteDeps = {
  ...residentDeps,
  clock,
  limits: { ...residentDeps.limits, INVITATION_VALID_DAYS: 7 },
  deliver: async (mail: ResidentInvitationMail) => {
    residentMails.push(mail);
    return true;
  },
};

/** A resident with an email in `org`, invited and accepted: their portal context and ids. */
async function acceptedResident(org: Org, owner: Ctx) {
  const email = freshEmail("resident");
  const { residentId } = await createResident(
    owner,
    { fullName: "Portal Person", phone: `9${String(next()).padStart(9, "5")}`, email },
    residentDeps,
  );
  await inviteResident(
    { ...owner, orgName: "Sweep PG", isDemo: false },
    { residentId },
    inviteDeps,
  );
  const mail = residentMails.findLast((m) => m.to === email)!;
  const token = decodeURIComponent(new URL(mail.link).pathname.split("/").pop()!);
  await acceptInvitation(
    { token, name: "Portal Person", password: PASSWORD },
    { userId: null, client: `198.18.9.${next()}` },
    invitationDeps,
  );
  const [account] = await database
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email));
  const portal = await resolvePortalCtx(database, {
    sessionId: `s-${account!.id}`,
    userId: account!.id,
    name: "p",
    email,
    emailVerified: true,
    twoFactorEnabled: false,
    activeMembershipId: null,
  });
  if (portal.status !== "ok") throw new Error("no portal ctx");
  void org;
  return { residentId, email, userId: account!.id, ctx: portal.ctx };
}

const STEP1 = {
  step: 1 as const,
  phone: "9845011111",
  emergencyName: "",
  emergencyPhone: "",
  emergencyRelation: "",
};

/** An uploaded, confirmed document of `residentId` (the browser's upload done by hand). */
async function uploadedDocument(
  ctx: Ctx,
  residentId: string,
  kind: "id_proof" | "agreement" | "photo" = "id_proof",
  confirm = true,
): Promise<string> {
  const ticket = await requestUpload(
    ctx,
    {
      residentId,
      kind,
      fileName: "scan.png",
      contentType: "image/png",
      sizeBytes: PNG_BYTES.length,
    },
    residentDeps,
  );
  await storage.acceptUpload(ticket.upload.fields.token!, "image/png", PNG_BYTES);
  if (confirm) await confirmUpload(ctx, { documentId: ticket.documentId }, residentDeps);
  return ticket.documentId;
}
// --- end track A ---

// feature 8 (maintenance)
const maintenanceDeps = {
  database,
  storage,
  clock,
  limits: {
    PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    MAX_UPLOAD_BYTES: 5_242_880,
    TICKET_MAX_PHOTOS: 3,
    TICKET_REOPEN_DAYS: 7,
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
  },
  // Emergency mail is not sent by the sweep.
  deliver: async () => true,
};
const TICKET = {
  category: "plumbing" as const,
  priority: "normal" as const,
  title: "Sweep ticket",
  description: "Something to repair.",
};

/** A confirmed photo on a ticket (the browser's upload done by hand). */
async function uploadedTicketPhoto(ctx: Ctx, ticketId: string): Promise<string> {
  const upload = await requestTicketPhotoUpload(
    ctx,
    { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: PNG_BYTES.length },
    maintenanceDeps,
  );
  await storage.acceptUpload(upload.upload.fields.token!, "image/png", PNG_BYTES);
  await confirmTicketPhotoUpload(ctx, { documentId: upload.documentId }, maintenanceDeps);
  return upload.documentId;
}
// communications
const commsDeps = {
  database,
  clock,
  limits: {
    PAGE_SIZE: 20,
    MAX_PAGE_SIZE: 100,
    ANNOUNCEMENT_MAX_RECIPIENTS: 20000,
    ANNOUNCEMENTS_PER_DAY: 20,
    ANNOUNCEMENT_EMAIL_BATCH: 30,
    MAIL_MAX_PER_SECOND: 1000,
    MAIL_MAX_ATTEMPTS: 5,
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
    // communications part 2
    JOB_MAX_ATTEMPTS: 5,
    DUES_REMINDER_OFFSETS: [-3, 0, 3],
    ANNOUNCEMENT_SCHEDULE_MAX_DAYS: 30,
  },
};

const PROPERTY = {
  name: "Sweep House",
  code: "SWEEP-1",
  address: "1 Test Road",
  mode: "pg" as const,
};

type Role = Ctx["role"];
type Org = { orgId: string; slug: string; ownerId: string };

/** Every organisation this file created: the audit scans read their rows only. */
const createdOrgs: string[] = [];

let counter = 0;
const next = () => ++counter;
const freshEmail = (label: string) => `${label}-${run}-${next()}@sweep.example`;

async function newOrg(label: string): Promise<Org> {
  const email = freshEmail(label);
  const result = await signUpOwner(
    { name: label, email, password: PASSWORD, orgName: `${label} PG ${run} ${next()}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  createdOrgs.push(result.orgId);
  return { orgId: result.orgId, slug: result.slug, ownerId: result.userId };
}

async function newPerson(label: string): Promise<string> {
  const id = `${label}-${run}-${next()}`;
  await database
    .insert(schema.user)
    .values({ id, name: label, email: `${id}@sweep.example`, emailVerified: true });
  return id;
}

async function addMembership(orgId: string, userId: string, role: Role): Promise<string> {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx
        .insert(schema.memberships)
        .values({ orgId, userId, role, allProperties: true })
        .returning({ id: schema.memberships.id });
      return row!.id;
    },
    database,
  );
}

/** A session row for the user (what Better Auth stores at sign-in); returns its id. */
async function newSession(userId: string): Promise<string> {
  const id = `sess-${run}-${next()}`;
  await database.insert(schema.session).values({
    id,
    userId,
    token: randomBytes(24).toString("base64url"),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  return id;
}

/** The context of `userId` in `slug`, as getCtx builds it (enrolled, so owners resolve). */
async function ctxOf(userId: string, slug: string, sessionId = `s-${userId}`): Promise<Ctx> {
  const result = await resolveCtx(
    database,
    {
      sessionId,
      userId,
      name: userId,
      email: `${userId}@session.example`,
      emailVerified: true,
      twoFactorEnabled: true,
      activeMembershipId: null,
    },
    slug,
  );
  if (result.status !== "ok") throw new Error(`no ctx for ${userId} in ${slug}`);
  return result.ctx;
}

function tokenFor(email: string): string {
  const mail = sent.findLast((m) => m.to === email);
  if (!mail) throw new Error(`no invitation mail to ${email}`);
  return decodeURIComponent(new URL(mail.link).pathname.split("/").pop()!);
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error(`expected an AppError, got ${String(error)}`);
  return error.code;
}

afterAll(() => pool.end());

// ---------------------------------------------------------------------------------------------
// AC15: every server action, pointed at another organisation
// ---------------------------------------------------------------------------------------------

/** Org A (the caller) and org B (the target), with something of B's for each action. */
interface World {
  a: Org & {
    ownerCtx: Ctx;
    ownerSessionId: string;
    // --- track A (residents): a signed-in resident of org A ---
    residentCtx: Ctx;
    // --- end track A ---
  };
  b: Org & {
    wardenId: string;
    wardenMembershipId: string;
    propertyId: string;
    roomTypeId: string;
    roomId: string;
    bedId: string;
    invitationId: string;
    ownerSessionId: string;
    // --- track A (residents) ---
    residentId: string;
    documentId: string;
    // --- end track A ---
    // --- track B (subscriptions-and-support) ---
    caseId: string;
    grantId: string;
    // --- end track B ---
    // feature 8 (maintenance)
    ticketId: string;
    ticketPhotoId: string;
    taskId: string;
    // billing: a cycle run with one invoice
    runId: string;
    invoiceId: string;
    // billing: a charge template and a stay charge
    templateId: string;
    stayId: string;
    stayChargeId: string;
    // billing: a correction waiting for approval
    correctionId: string;
    // payments-and-ledger: a payment of org B
    paymentId: string;
    // communications
    announcementId: string;
    notificationId: string;
    // communications part 2: a real scheduled announcement of org B
    scheduledId: string;
    // subscriptions part 2
    exportId: string;
    // checkout-and-settlement: an active notice on org B's billed stay, its draft settlement and
    // a pending evidence upload
    noticeId: string;
    settlementId: string;
    evidenceDocumentId: string;
    // bulk-import: a batch waiting for its file
    importBatchId: string;
  };
}

type IsolationCase =
  { foreignIds: (w: World) => Promise<unknown>; expected: string } | { noForeignId: string };

const supportDeps = { database };
// billing
const billingDeps = { ...billDeps(clockOn("2026-12-07")), database };
const supportAccessDeps = { database, limits: { SUPPORT_ACCESS_MAX_HOURS: 72 } };

/** A platform operator (user + platform role), inserted as the administrator. */
async function sweepOperator(label: string): Promise<{ userId: string; email: string }> {
  const userId = `${label}-${run}-${next()}`;
  const email = `${userId}@platform.example`;
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [userId, email],
    );
    await admin.query(
      `insert into platform_roles (user_id, role) values ($1, 'support_operator')`,
      [userId],
    );
  } finally {
    await admin.end();
  }
  return { userId, email };
}

const MISSING_ORG = "00000000-0000-4000-8000-000000000000";
const PLATFORM_ADMIN = {
  userId: "platform-sweep-admin",
  sessionId: "s",
  name: "Operator",
  email: "operator@platform.example",
  roles: ["platform_admin" as const],
};
const platformDeps = () => ({
  database,
  limits: { GRACE_DAYS: 7, PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 },
});

// dashboard-and-reports: deps, and org B's expense, receipt upload and export for the sweep
const reportSweepLimits = {
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  DASHBOARD_WINDOW_DAYS: 7,
  JOB_MAX_ATTEMPTS: 5,
  JOB_BATCH_SECONDS: 40,
  JOB_KICK_SECONDS: 10,
  EXPORT_MAX_ROWS: 1000,
  EXPORT_PDF_MAX_ROWS: 100,
  EXPORT_KEEP_DAYS: 7,
  MAX_UPLOAD_BYTES: 1_000_000,
};
// A clock made when the deps are: the export job is enqueued with the database's now(), and in
// a full run this file reaches the report cases long after it was loaded (retro R79).
const reportSweepDeps = () => ({
  database,
  clock: fakeClock(new Date(Date.now() + 60_000)),
  storage,
  limits: reportSweepLimits,
  services: { storage, exportLimits: reportSweepLimits },
});
const SWEEP_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const expenseInput = (propertyId: string) => ({
  propertyId,
  category: "repairs" as const,
  vendor: "Sweep Vendor",
  amountPaise: 10_000,
  spentOn: "2026-01-05",
  mode: "cash" as const,
  idempotencyKey: randomUUID(),
});
let foreignReports:
  | { expenseId: string; receiptDocumentId: string; pendingDocumentId: string; exportId: string }
  | undefined;
async function foreignReportsOf(b: { ownerId: string; slug: string; propertyId: string }) {
  if (foreignReports) return foreignReports;
  const owner = await ctxOf(b.ownerId, b.slug);
  const deps = reportSweepDeps();
  const { expenseId } = await recordExpense(owner, expenseInput(b.propertyId), deps);
  const upload = await requestExpenseReceiptUpload(
    owner,
    { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: SWEEP_PNG.length },
    deps,
  );
  await storage.acceptUpload(upload.upload.fields.token!, "image/png", SWEEP_PNG);
  await confirmExpenseReceiptUpload(owner, { documentId: upload.documentId }, deps);
  const { expenseId: second } = await recordExpense(owner, expenseInput(b.propertyId), deps);
  const pending = await requestExpenseReceiptUpload(
    owner,
    { expenseId: second, fileName: "p.png", contentType: "image/png", sizeBytes: 10 },
    deps,
  );
  const { exportId } = await requestExport(
    owner,
    { report: "expenses", format: "csv", filters: {}, idempotencyKey: randomUUID() },
    deps,
  );
  foreignReports = {
    expenseId,
    receiptDocumentId: upload.documentId,
    pendingDocumentId: pending.documentId,
    exportId,
  };
  return foreignReports;
}

/**
 * Every exported server action under `src/app`, keyed by its exported name. Each either takes
 * an id that could be another organisation's (then: called with org B's id) or names why it
 * can't reach another organisation at all. Every action that runs in an organisation first
 * passes `getCtx(orgSlug)`, whose answer for org B's slug is the separate case below.
 */
const SERVER_ACTIONS: Record<string, IsolationCase> = {
  /* ===== track B: subscriptions-and-support (appended; see docs/plans/PARALLEL.md) ===== */
  openCaseAction: {
    noForeignId: "takes a subject and a message; the organisation is the caller's (getCtx)",
  },
  grantSupportAccessAction: {
    noForeignId: "takes an operator email, hours and a reason; the organisation is the caller's",
  },
  replyToCaseAction: {
    foreignIds: (w) =>
      replyToCase(w.a.ownerCtx, { caseId: w.b.caseId, body: "Sweep" }, supportDeps),
    expected: "NOT_FOUND",
  },
  revokeSupportAccessAction: {
    foreignIds: (w) =>
      revokeSupportAccess(w.a.ownerCtx, { grantId: w.b.grantId }, supportAccessDeps),
    expected: "NOT_FOUND",
  },
  // A platform operator names the organisation too: B's case under A's organisation id is
  // NOT_FOUND, because the case is read only inside the organisation it belongs to.
  platformReplyAction: {
    foreignIds: (w) =>
      platformReply(
        PLATFORM_ADMIN,
        { orgId: w.a.orgId, caseId: w.b.caseId, body: "Sweep" },
        supportDeps,
      ),
    expected: "NOT_FOUND",
  },
  setCaseStatusAction: {
    foreignIds: (w) =>
      setCaseStatus(
        PLATFORM_ADMIN,
        { orgId: w.a.orgId, caseId: w.b.caseId, status: "resolved" },
        supportDeps,
      ),
    expected: "NOT_FOUND",
  },
  // The platform actions take an organisation id: one that doesn't exist (or isn't a UUID) is
  // NOT_FOUND for a platform admin, and an organisation owner without a platform role is
  // FORBIDDEN before anything else.
  changePlanAction: {
    foreignIds: () =>
      changePlan(PLATFORM_ADMIN, { orgId: MISSING_ORG, planCode: "free" }, platformDeps()),
    expected: "NOT_FOUND",
  },
  extendTrialAction: {
    foreignIds: () => extendTrial(PLATFORM_ADMIN, { orgId: MISSING_ORG, days: 3 }, platformDeps()),
    expected: "NOT_FOUND",
  },
  recordRenewalAction: {
    foreignIds: () =>
      recordRenewal(
        PLATFORM_ADMIN,
        { orgId: MISSING_ORG, periodEnd: new Date(Date.now() + 86_400_000) },
        platformDeps(),
      ),
    expected: "NOT_FOUND",
  },
  setSubscriptionStatusAction: {
    foreignIds: () =>
      setSubscriptionStatus(
        PLATFORM_ADMIN,
        { orgId: MISSING_ORG, status: "read_only", reason: "Sweep" },
        platformDeps(),
      ),
    expected: "NOT_FOUND",
  },
  switchActiveRoleAction: {
    foreignIds: (w) =>
      switchActiveRole(
        { ...w.a.ownerCtx, sessionId: w.a.ownerSessionId },
        { membershipId: w.b.wardenMembershipId },
        memberDeps,
      ),
    expected: "NOT_FOUND",
  },
  inviteStaffAction: {
    noForeignId: "takes an email and a role; the organisation is the caller's (getCtx)",
  },
  resendInvitationAction: {
    foreignIds: (w) =>
      resendInvitation(w.a.ownerCtx, { invitationId: w.b.invitationId }, invitationDeps),
    expected: "NOT_FOUND",
  },
  revokeInvitationAction: {
    foreignIds: (w) =>
      revokeInvitation(w.a.ownerCtx, { invitationId: w.b.invitationId }, invitationDeps),
    expected: "NOT_FOUND",
  },
  changeMemberRoleAction: {
    foreignIds: (w) =>
      changeMemberRole(
        w.a.ownerCtx,
        { membershipId: w.b.wardenMembershipId, role: "accountant" },
        memberDeps,
      ),
    expected: "NOT_FOUND",
  },
  revokeMemberAction: {
    foreignIds: (w) =>
      revokeMember(
        w.a.ownerCtx,
        { membershipId: w.b.wardenMembershipId, reason: "Isolation sweep" },
        memberDeps,
      ),
    expected: "NOT_FOUND",
  },
  createPropertyAction: {
    noForeignId: "creates a property in the caller's organisation; no existing id is taken",
  },
  updatePropertyAction: {
    foreignIds: (w) =>
      updateProperty(w.a.ownerCtx, { ...PROPERTY, propertyId: w.b.propertyId }, inventoryDeps),
    expected: "NOT_FOUND",
  },
  archivePropertyAction: {
    foreignIds: (w) =>
      archiveProperty(w.a.ownerCtx, { propertyId: w.b.propertyId, reason: "Sweep" }, inventoryDeps),
    expected: "NOT_FOUND",
  },
  upsertBlockAction: {
    foreignIds: (w) =>
      upsertBlock(w.a.ownerCtx, { propertyId: w.b.propertyId, name: "Sweep" }, inventoryDeps),
    expected: "NOT_FOUND",
  },
  upsertFloorAction: {
    foreignIds: (w) =>
      upsertFloor(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, label: "Sweep", level: 1 },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  upsertRoomTypeAction: {
    foreignIds: (w) =>
      upsertRoomType(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, name: "Sweep", capacity: 2 },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  setRateCardAction: {
    foreignIds: (w) =>
      setRateCard(
        w.a.ownerCtx,
        {
          propertyId: w.b.propertyId,
          roomTypeId: w.b.roomTypeId,
          monthlyRupees: 1,
          depositRupees: 1,
          effectiveFrom: "2026-01-01",
        },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  createRoomAction: {
    foreignIds: (w) =>
      createRoom(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, number: "99", roomTypeId: w.b.roomTypeId },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  addBedsAction: {
    foreignIds: (w) =>
      addBeds(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, roomId: w.b.roomId, bedCodes: ["SWEEP"] },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  archiveBedAction: {
    foreignIds: (w) =>
      archiveBed(w.a.ownerCtx, { bedId: w.b.bedId, reason: "Sweep" }, inventoryDeps),
    expected: "NOT_FOUND",
  },
  setBedConditionAction: {
    foreignIds: (w) =>
      setBedCondition(
        w.a.ownerCtx,
        { bedId: w.b.bedId, condition: "blocked", reason: "Sweep" },
        inventoryDeps,
      ),
    expected: "NOT_FOUND",
  },
  setMemberPropertiesAction: {
    foreignIds: (w) =>
      setMemberProperties(
        w.a.ownerCtx,
        { membershipId: w.b.wardenMembershipId, allProperties: true, propertyIds: [] },
        memberDeps,
      ),
    expected: "NOT_FOUND",
  },
  acceptInvitationAction: {
    // The token names its organisation; a guessed one for org B is unknown there.
    foreignIds: (w) =>
      acceptInvitation(
        { token: `${w.b.orgId}.${randomBytes(32).toString("base64url")}` },
        { userId: w.a.ownerId, client: "198.18.7.7" },
        invitationDeps,
      ),
    expected: "INVITE_INVALID",
  },
  endSessionAction: {
    foreignIds: (w) => endSession(w.a.ownerId, w.b.ownerSessionId, { database, logger: silent }),
    expected: "NOT_FOUND",
  },
  signUpOwnerAction: { noForeignId: "creates a new organisation; no existing id is taken" },
  rememberPendingVerificationAction: { noForeignId: "stores an email in the caller's cookie" },
  rememberPendingResetAction: { noForeignId: "stores an email in the caller's cookie" },
  totpSetupAction: { noForeignId: "renders the caller's own otpauth URI; no id is taken" },
  // --- track A (residents) ---
  createResidentAction: {
    // A preferred property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      createResident(
        w.a.ownerCtx,
        { fullName: "Sweep", phone: "9000000009", preferredPropertyId: w.b.propertyId },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  updateResidentAction: {
    foreignIds: (w) =>
      updateResident(
        w.a.ownerCtx,
        { residentId: w.b.residentId, fullName: "Sweep", phone: "9000000009" },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  requestUploadAction: {
    foreignIds: (w) =>
      requestUpload(
        w.a.ownerCtx,
        {
          residentId: w.b.residentId,
          kind: "photo",
          fileName: "a.png",
          contentType: "image/png",
          sizeBytes: 10,
        },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmUploadAction: {
    foreignIds: (w) => confirmUpload(w.a.ownerCtx, { documentId: w.b.documentId }, residentDeps),
    expected: "NOT_FOUND",
  },
  inviteResidentAction: {
    foreignIds: (w) =>
      inviteResident(
        { ...w.a.ownerCtx, orgName: "Alpha", isDemo: false },
        { residentId: w.b.residentId },
        inviteDeps,
      ),
    expected: "NOT_FOUND",
  },
  saveOnboardingStepAction: {
    // Org A's own resident, signed in, pointing at org B's resident.
    foreignIds: (w) =>
      saveOnboardingStep(
        w.a.residentCtx,
        { residentId: w.b.residentId, step: 3, rulesAccepted: true },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  updateOwnProfileAction: {
    foreignIds: (w) =>
      updateOwnProfile(
        w.a.residentCtx,
        {
          residentId: w.b.residentId,
          phone: "9000000009",
          emergencyName: "",
          emergencyPhone: "",
          emergencyRelation: "",
        },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  requestOwnUploadAction: {
    foreignIds: (w) =>
      requestUpload(
        w.a.residentCtx,
        {
          residentId: w.b.residentId,
          kind: "photo",
          fileName: "a.png",
          contentType: "image/png",
          sizeBytes: 10,
        },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmOwnUploadAction: {
    foreignIds: (w) => confirmUpload(w.a.residentCtx, { documentId: w.b.documentId }, residentDeps),
    expected: "NOT_FOUND",
  },
  setVerificationStatusAction: {
    foreignIds: (w) =>
      setVerificationStatus(
        w.a.ownerCtx,
        { residentId: w.b.residentId, status: "verified" },
        residentDeps,
      ),
    expected: "NOT_FOUND",
  },
  // --- end track A ---
  // feature 4 (allocation)
  holdBedAction: {
    // Org B's resident and bed are unknown to org A's owner.
    foreignIds: (w) =>
      holdBed(
        w.a.ownerCtx,
        { residentId: w.b.residentId, bedId: w.b.bedId, startDate: "2099-01-01" },
        allocationDeps,
      ),
    expected: "NOT_FOUND",
  },
  assignBedAction: {
    foreignIds: (w) =>
      assignBed(
        w.a.ownerCtx,
        {
          residentId: w.b.residentId,
          bedId: w.b.bedId,
          startDate: "2099-01-01",
          monthlyRatePaise: 1000,
          depositPaise: 1000,
          billingCycle: "monthly",
          idempotencyKey: `sweep-${run}-assign`,
        },
        allocationDeps,
      ),
    expected: "NOT_FOUND",
  },
  cancelAllocationAction: {
    // A real stay of org B: org A's owner can't see it.
    foreignIds: async (w) =>
      cancelAllocation(
        w.a.ownerCtx,
        { stayId: await foreignStayOf(w.b), reason: "Sweep" },
        allocationDeps,
      ),
    expected: "NOT_FOUND",
  },
  checkInAction: {
    foreignIds: async (w) =>
      checkIn(
        w.a.ownerCtx,
        {
          stayId: await foreignStayOf(w.b),
          rulesAck: true,
          keysIssued: true,
          idempotencyKey: `sweep-${run}-checkin`,
        },
        allocationDeps,
      ),
    expected: "NOT_FOUND",
  },
  transferResidentAction: {
    foreignIds: async (w) =>
      transferResident(
        w.a.ownerCtx,
        {
          stayId: await foreignStayOf(w.b),
          toBedId: w.b.bedId,
          reason: "Sweep",
          idempotencyKey: `sweep-${run}-transfer`,
        },
        allocationDeps,
      ),
    expected: "NOT_FOUND",
  },
  // --- end feature 4 (allocation) ---
  // feature 8 (maintenance)
  createTicketAction: {
    // A property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      createTicket(
        w.a.ownerCtx,
        { ...TICKET, propertyId: w.b.propertyId, idempotencyKey: randomUUID() },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  assignTicketAction: {
    foreignIds: (w) =>
      assignTicket(
        w.a.ownerCtx,
        {
          ticketId: w.b.ticketId,
          assigneeMembershipId: w.b.wardenMembershipId,
          fromStatus: "open",
        },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  setTicketPriorityAction: {
    foreignIds: (w) =>
      setTicketPriority(
        w.a.ownerCtx,
        { ticketId: w.b.ticketId, priority: "emergency" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  updateTicketStatusAction: {
    foreignIds: (w) =>
      updateTicketStatus(
        w.a.ownerCtx,
        { ticketId: w.b.ticketId, fromStatus: "open", action: "start" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  closeTicketAction: {
    foreignIds: (w) =>
      closeTicket(
        w.a.ownerCtx,
        { ticketId: w.b.ticketId, fromStatus: "open", reason: "duplicate" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  reopenTicketAction: {
    foreignIds: (w) =>
      reopenTicket(
        w.a.ownerCtx,
        { ticketId: w.b.ticketId, fromStatus: "closed", reason: "Again" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  requestTicketPhotoUploadAction: {
    foreignIds: (w) =>
      requestTicketPhotoUpload(
        w.a.ownerCtx,
        { ticketId: w.b.ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmTicketPhotoUploadAction: {
    foreignIds: (w) =>
      confirmTicketPhotoUpload(w.a.ownerCtx, { documentId: w.b.ticketPhotoId }, maintenanceDeps),
    expected: "NOT_FOUND",
  },
  createTaskAction: {
    foreignIds: (w) =>
      createTask(
        w.a.ownerCtx,
        {
          propertyId: w.b.propertyId,
          title: "Sweep",
          assigneeMembershipId: w.b.wardenMembershipId,
          dueOn: "2026-12-10",
          idempotencyKey: randomUUID(),
        },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  updateTaskAction: {
    foreignIds: (w) =>
      updateTask(w.a.ownerCtx, { taskId: w.b.taskId, action: "cancel" }, maintenanceDeps),
    expected: "NOT_FOUND",
  },
  createComplaintAction: {
    noForeignId: "takes no id: the property is the resident's own profile's (getPortalCtx)",
  },
  confirmResolutionAction: {
    // Org A's own resident, signed in, pointing at org B's ticket.
    foreignIds: (w) =>
      confirmResolution(
        w.a.residentCtx,
        { ticketId: w.b.ticketId, fromStatus: "resolved" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  reopenComplaintAction: {
    foreignIds: (w) =>
      reopenTicket(
        w.a.residentCtx,
        { ticketId: w.b.ticketId, fromStatus: "closed", reason: "Again" },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  requestComplaintPhotoUploadAction: {
    foreignIds: (w) =>
      requestTicketPhotoUpload(
        w.a.residentCtx,
        { ticketId: w.b.ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
        maintenanceDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmComplaintPhotoUploadAction: {
    foreignIds: (w) =>
      confirmTicketPhotoUpload(w.a.residentCtx, { documentId: w.b.ticketPhotoId }, maintenanceDeps),
    expected: "NOT_FOUND",
  },
  // billing
  startCycleRunAction: {
    foreignIds: (w) =>
      startCycleRun(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, periodStart: "2026-12-01" },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  continueCycleRunAction: {
    foreignIds: (w) => continueCycleRun(w.a.ownerCtx, { runId: w.b.runId }, billingDeps),
    expected: "NOT_FOUND",
  },
  previewCycleRunAction: {
    foreignIds: (w) =>
      previewCycleRun(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, periodStart: "2026-12-01" },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  upsertChargeTemplateAction: {
    foreignIds: (w) =>
      upsertChargeTemplate(
        w.a.ownerCtx,
        { templateId: w.b.templateId, name: "Sweep", kind: "fee", monthlyPaise: 100 },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  archiveChargeTemplateAction: {
    foreignIds: (w) =>
      archiveChargeTemplate(w.a.ownerCtx, { templateId: w.b.templateId }, billingDeps),
    expected: "NOT_FOUND",
  },
  addStayChargeAction: {
    foreignIds: (w) =>
      addStayCharge(
        w.a.ownerCtx,
        {
          stayId: w.b.stayId,
          kind: "fee",
          description: "Sweep",
          monthlyPaise: 100,
          effectiveFrom: "2026-12-20",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  endStayChargeAction: {
    foreignIds: (w) =>
      endStayCharge(
        w.a.ownerCtx,
        { stayChargeId: w.b.stayChargeId, effectiveTo: "2027-01-01" },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  issueAdhocInvoiceAction: {
    foreignIds: (w) =>
      issueAdhocInvoice(
        w.a.ownerCtx,
        {
          residentId: w.b.residentId,
          propertyId: w.b.propertyId,
          dueDate: "2026-12-31",
          lines: [{ kind: "fee", description: "Sweep", amountPaise: 100 }],
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  createAdjustmentAction: {
    foreignIds: (w) =>
      createAdjustment(
        w.a.ownerCtx,
        {
          invoiceId: w.b.invoiceId,
          lineKind: "rent",
          amountPaise: -100,
          reason: "Sweep",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  voidInvoiceAction: {
    foreignIds: (w) =>
      voidInvoice(w.a.ownerCtx, { invoiceId: w.b.invoiceId, reason: "Sweep" }, billingDeps),
    expected: "NOT_FOUND",
  },
  approveCorrectionAction: {
    foreignIds: (w) =>
      approveCorrection(w.a.ownerCtx, { correctionId: w.b.correctionId }, billingDeps),
    expected: "NOT_FOUND",
  },
  rejectCorrectionAction: {
    foreignIds: (w) =>
      rejectCorrection(
        w.a.ownerCtx,
        { correctionId: w.b.correctionId, reason: "Sweep" },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  setBillingSettingsAction: {
    foreignIds: (w) =>
      setBillingSettings(
        w.a.ownerCtx,
        { propertyId: w.b.propertyId, cycleStartMonth: 7 },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  // communications
  publishAnnouncementAction: {
    // A property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      publishAnnouncement(
        w.a.ownerCtx,
        {
          propertyIds: [w.b.propertyId],
          roles: ["warden"],
          title: "Sweep",
          body: "Sweep",
          urgent: false,
          idempotencyKey: randomUUID(),
        },
        commsDeps,
      ),
    expected: "NOT_FOUND",
  },
  previewAudienceAction: {
    foreignIds: (w) =>
      previewAudience(
        w.a.ownerCtx,
        { propertyIds: [w.b.propertyId], roles: ["warden"] },
        commsDeps,
      ),
    expected: "NOT_FOUND",
  },
  sendAnnouncementEmailsAction: {
    foreignIds: (w) =>
      sendAnnouncementEmails(w.a.ownerCtx, { announcementId: w.b.announcementId }, commsDeps),
    expected: "NOT_FOUND",
  },
  retryFailedEmailsAction: {
    foreignIds: (w) =>
      retryFailedEmails(w.a.ownerCtx, { announcementId: w.b.announcementId }, commsDeps),
    expected: "NOT_FOUND",
  },
  markNotificationsReadAction: {
    foreignIds: (w) =>
      markNotificationsRead(w.a.ownerCtx, { ids: [w.b.notificationId] }, commsDeps),
    expected: "NOT_FOUND",
  },
  markPortalNotificationsReadAction: {
    foreignIds: (w) =>
      markNotificationsRead(w.a.residentCtx, { ids: [w.b.notificationId] }, commsDeps),
    expected: "NOT_FOUND",
  },
  setNotificationPreferenceAction: {
    noForeignId: "takes a kind, a channel and a flag; the user and organisation are the caller's",
  },
  setPortalNotificationPreferenceAction: {
    noForeignId: "takes a kind, a channel and a flag; the user and organisation are the caller's",
  },
  // subscriptions part 2
  requestOrgExportAction: {
    noForeignId:
      "takes no id: the organisation is the caller's (getCtx); org B's export is the next test",
  },
  requestClosureAction: {
    noForeignId:
      "takes the caller's own slug as confirmation: it closes the caller's organisation only (getCtx); another organisation's slug is a 404 before the service runs",
  },
  reopenOrganisationAction: {
    noForeignId: "takes no id: it reopens the caller's own organisation (getCtx)",
  },
  // A platform admin names the organisation: one that doesn't exist is NOT_FOUND.
  purgeOrganisationAction: {
    foreignIds: () =>
      purgeOrganisation(
        PLATFORM_ADMIN,
        { orgId: MISSING_ORG, confirmSlug: "missing" },
        {
          database,
          storage,
        },
      ),
    expected: "NOT_FOUND",
  }, // checkout-and-settlement
  submitNoticeAction: {
    // Org B's stay under org A's owner.
    foreignIds: async (w) =>
      submitNotice(
        w.a.ownerCtx,
        {
          stayId: await foreignStayOf(w.b),
          reason: "Sweep",
          idempotencyKey: randomUUID(),
        },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  withdrawNoticeAction: {
    foreignIds: (w) =>
      withdrawNotice(w.a.ownerCtx, { noticeId: w.b.noticeId, reason: "Sweep" }, { database }),
    expected: "NOT_FOUND",
  },
  giveNoticeAction: {
    noForeignId:
      "takes no id: the stay is the signed-in resident's own current stay (getPortalCtx)",
  },
  confirmExitAction: {
    // Org B's stay under org A's owner.
    foreignIds: async (w) =>
      confirmExit(
        w.a.ownerCtx,
        { stayId: await foreignStayOf(w.b), keysReturned: true, idempotencyKey: randomUUID() },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  prepareSettlementAction: {
    foreignIds: async (w) =>
      prepareSettlement(
        w.a.ownerCtx,
        { stayId: await foreignStayOf(w.b), inspection: { items: [] }, deductions: [] },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  requestSettlementEvidenceUploadAction: {
    foreignIds: (w) =>
      requestSettlementEvidenceUpload(
        w.a.ownerCtx,
        {
          settlementId: w.b.settlementId,
          fileName: "evidence.png",
          contentType: "image/png",
          sizeBytes: 10,
        },
        settleDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmSettlementEvidenceUploadAction: {
    foreignIds: (w) =>
      confirmSettlementEvidenceUpload(
        w.a.ownerCtx,
        { documentId: w.b.evidenceDocumentId },
        settleDeps,
      ),
    expected: "NOT_FOUND",
  },
  submitSettlementAction: {
    foreignIds: (w) =>
      submitSettlement(w.a.ownerCtx, { settlementId: w.b.settlementId }, { database }),
    expected: "NOT_FOUND",
  },
  returnSettlementAction: {
    foreignIds: (w) =>
      returnSettlement(
        w.a.ownerCtx,
        { settlementId: w.b.settlementId, reason: "Sweep" },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  approveSettlementAction: {
    foreignIds: (w) =>
      approveSettlement(
        w.a.ownerCtx,
        { settlementId: w.b.settlementId, expectedRefundablePaise: 0 },
        settleDeps,
      ),
    expected: "NOT_FOUND",
  },
  recordRefundAction: {
    foreignIds: (w) =>
      recordRefund(
        w.a.ownerCtx,
        {
          settlementId: w.b.settlementId,
          amountPaise: 100,
          method: "cash",
          paidOn: "2026-12-07",
          idempotencyKey: randomUUID(),
        },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  disputeSettlementAction: {
    // Org A's own resident, signed in, pointing at org B's settlement.
    foreignIds: (w) =>
      disputeSettlement(
        w.a.residentCtx,
        { settlementId: w.b.settlementId, reason: "Sweep" },
        { database },
      ),
    expected: "NOT_FOUND",
  },
  withdrawOwnNoticeAction: {
    // Org A's own resident, signed in, pointing at org B's notice.
    foreignIds: (w) =>
      withdrawNotice(w.a.residentCtx, { noticeId: w.b.noticeId, reason: "Sweep" }, { database }),
    expected: "NOT_FOUND",
  },
  /* ===== payments-and-ledger (appended; see docs/plans/PARALLEL.md) ===== */
  recordOfflinePaymentAction: {
    foreignIds: (w) =>
      recordOfflinePayment(
        w.a.ownerCtx,
        {
          residentId: w.b.residentId,
          propertyId: w.b.propertyId,
          amountPaise: 100,
          method: "cash",
          receivedOn: "2026-12-07",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  startOnlinePaymentAction: {
    foreignIds: (w) =>
      startOnlinePayment(
        w.a.residentCtx,
        { invoiceIds: [w.b.invoiceId], idempotencyKey: randomUUID() },
        {
          ...billingDeps,
          limits: { ...billingDeps.limits, ONLINE_PAYMENT_EXPIRY_MINUTES: 30 },
          provider: fakeProvider(),
          baseUrl: "http://localhost:3000",
        },
      ),
    expected: "NOT_FOUND",
  },
  requestProofUploadAction: {
    noForeignId:
      "takes a file name, type and size: the proof belongs to the caller's resident (getCtx)",
  },
  confirmProofUploadAction: {
    foreignIds: (w) =>
      confirmProofUpload(w.a.residentCtx, { documentId: w.b.documentId }, billingDeps),
    expected: "NOT_FOUND",
  },
  submitPaymentClaimAction: {
    foreignIds: (w) =>
      submitPaymentClaim(
        w.a.residentCtx,
        {
          amountPaise: 100,
          method: "cash",
          paidOn: "2026-12-07",
          proofDocumentId: w.b.documentId,
          idempotencyKey: randomUUID(),
        },
        { ...billingDeps, limits: { ...billingDeps.limits, PAYMENT_CLAIMS_MAX_PENDING: 3 } },
      ),
    expected: "NOT_FOUND",
  },
  reviewPaymentProofAction: {
    foreignIds: (w) =>
      reviewPaymentProof(
        w.a.ownerCtx,
        { paymentId: w.b.paymentId, decision: "accept" },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  syncProviderSettlementsAction: {
    noForeignId:
      "takes a date range; the settlements fetched are the caller's organisation's (getCtx)",
  },
  matchProviderSettlementAction: {
    foreignIds: (w) =>
      matchProviderSettlement(
        w.a.ownerCtx,
        { settlementId: randomUUID(), paymentId: w.b.paymentId },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  reversePaymentAction: {
    foreignIds: (w) =>
      reversePayment(w.a.ownerCtx, { paymentId: w.b.paymentId, reason: "Sweep" }, billingDeps),
    expected: "NOT_FOUND",
  },
  previewAllocationAction: {
    foreignIds: (w) =>
      previewAllocation(
        w.a.ownerCtx,
        { residentId: w.b.residentId, propertyId: w.b.propertyId },
        billingDeps,
      ),
    expected: "NOT_FOUND",
  },
  // communications part 2
  // AC14: each action below is called with org B's ids (a real scheduled row for the cancel)
  scheduleAnnouncementAction: {
    // A property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      scheduleAnnouncement(
        w.a.ownerCtx,
        {
          propertyIds: [w.b.propertyId],
          roles: ["warden"],
          title: "Sweep",
          body: "Sweep",
          urgent: false,
          idempotencyKey: randomUUID(),
          publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        commsDeps,
      ),
    expected: "NOT_FOUND",
  },
  cancelScheduledAnnouncementAction: {
    foreignIds: (w) =>
      cancelScheduledAnnouncement(
        w.a.ownerCtx,
        { scheduledAnnouncementId: w.b.scheduledId },
        commsDeps,
      ),
    expected: "NOT_FOUND",
  },
  retryReminderEmailsAction: {
    foreignIds: (w) => retryReminderEmails(w.a.ownerCtx, { invoiceId: w.b.invoiceId }, commsDeps),
    expected: "NOT_FOUND",
  },
  // dashboard-and-reports
  recordExpenseAction: {
    foreignIds: (w) => recordExpense(w.a.ownerCtx, expenseInput(w.b.propertyId), reportSweepDeps()),
    expected: "NOT_FOUND",
  },
  voidExpenseAction: {
    foreignIds: async (w) =>
      voidExpense(
        w.a.ownerCtx,
        { expenseId: (await foreignReportsOf(w.b)).expenseId, reason: "Sweep" },
        reportSweepDeps(),
      ),
    expected: "NOT_FOUND",
  },
  requestExpenseReceiptUploadAction: {
    foreignIds: async (w) =>
      requestExpenseReceiptUpload(
        w.a.ownerCtx,
        {
          expenseId: (await foreignReportsOf(w.b)).expenseId,
          fileName: "r.png",
          contentType: "image/png",
          sizeBytes: 10,
        },
        reportSweepDeps(),
      ),
    expected: "NOT_FOUND",
  },
  confirmExpenseReceiptUploadAction: {
    foreignIds: async (w) =>
      confirmExpenseReceiptUpload(
        w.a.ownerCtx,
        { documentId: (await foreignReportsOf(w.b)).pendingDocumentId },
        reportSweepDeps(),
      ),
    expected: "NOT_FOUND",
  },
  requestExportAction: {
    // A property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      requestExport(
        w.a.ownerCtx,
        {
          report: "occupancy",
          format: "csv",
          filters: { propertyId: w.b.propertyId },
          idempotencyKey: randomUUID(),
        },
        reportSweepDeps(),
      ),
    expected: "NOT_FOUND",
  },
  continueReportExportsAction: {
    noForeignId:
      "takes no id: it kicks the caller's own queued exports (getCtx); another member's or organisation's export is never read",
  },
  // bulk-import
  requestImportUploadAction: {
    // A property of org B is unknown to org A's owner.
    foreignIds: (w) =>
      requestImportUpload(
        w.a.ownerCtx,
        {
          kind: "residents",
          propertyId: w.b.propertyId,
          fileName: "sweep.csv",
          contentType: "text/csv",
          sizeBytes: 10,
        },
        importSweepDeps,
      ),
    expected: "NOT_FOUND",
  },
  confirmImportUploadAction: {
    foreignIds: (w) =>
      confirmImportUpload(w.a.ownerCtx, { batchId: w.b.importBatchId }, { database }),
    expected: "NOT_FOUND",
  },
  setImportMappingAction: {
    foreignIds: (w) =>
      setImportMapping(w.a.ownerCtx, { batchId: w.b.importBatchId, mapping: {} }, { database }),
    expected: "NOT_FOUND",
  },
  runDryRunAction: {
    foreignIds: (w) => runDryRun(w.a.ownerCtx, { batchId: w.b.importBatchId }, { database }),
    expected: "NOT_FOUND",
  },
  commitImportAction: {
    foreignIds: (w) => commitImport(w.a.ownerCtx, { batchId: w.b.importBatchId }, { database }),
    expected: "NOT_FOUND",
  },
  continueImportAction: {
    foreignIds: (w) => continueImport(w.a.ownerCtx, { batchId: w.b.importBatchId }, { database }),
    expected: "NOT_FOUND",
  },
  setRowResolutionsAction: {
    foreignIds: (w) =>
      setRowResolutions(w.a.ownerCtx, { batchId: w.b.importBatchId, all: "skip" }, { database }),
    expected: "NOT_FOUND",
  },
  cancelImportAction: {
    foreignIds: (w) => cancelImport(w.a.ownerCtx, { batchId: w.b.importBatchId }, importSweepDeps),
    expected: "NOT_FOUND",
  },
};

/** Exported functions of every `"use server"` module under src/app. */
function serverActionsInApp(): string[] {
  const names: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry)) {
        const source = readFileSync(path, "utf8");
        if (!/^\s*["']use server["'];?/.test(source)) continue;
        for (const match of source.matchAll(/^export\s+async\s+function\s+(\w+)/gm)) {
          names.push(match[1]!);
        }
      }
    }
  };
  walk(join(process.cwd(), "src/app"));
  return names.sort();
}

/** Org B as its own organisation sees it, plus its people's sessions (a global table). */
async function snapshotOf(w: World) {
  const orgId = w.b.orgId;
  const tenant = await withTenant(
    { orgId },
    async (tx) => ({
      memberships: await tx
        .select()
        .from(schema.memberships)
        .where(eq(schema.memberships.orgId, orgId))
        .orderBy(asc(schema.memberships.id)),
      properties: await tx
        .select()
        .from(schema.properties)
        .where(eq(schema.properties.orgId, orgId))
        .orderBy(asc(schema.properties.id)),
      roomTypes: await tx.select().from(schema.roomTypes).where(eq(schema.roomTypes.orgId, orgId)),
      rateCards: await tx.select().from(schema.rateCards).where(eq(schema.rateCards.orgId, orgId)),
      rooms: await tx.select().from(schema.rooms).where(eq(schema.rooms.orgId, orgId)),
      beds: await tx
        .select()
        .from(schema.beds)
        .where(eq(schema.beds.orgId, orgId))
        .orderBy(asc(schema.beds.id)),
      blocks: await tx.select().from(schema.blocks).where(eq(schema.blocks.orgId, orgId)),
      floors: await tx.select().from(schema.floors).where(eq(schema.floors.orgId, orgId)),
      // --- track A (residents) ---
      residents: await tx
        .select()
        .from(schema.residents)
        .where(eq(schema.residents.orgId, orgId))
        .orderBy(asc(schema.residents.id)),
      documents: await tx
        .select()
        .from(schema.documents)
        .where(eq(schema.documents.orgId, orgId))
        .orderBy(asc(schema.documents.id)),
      // --- end track A ---
      // feature 8 (maintenance)
      tickets: await tx
        .select()
        .from(schema.tickets)
        .where(eq(schema.tickets.orgId, orgId))
        .orderBy(asc(schema.tickets.id)),
      ticketEvents: await tx
        .select()
        .from(schema.ticketEvents)
        .where(eq(schema.ticketEvents.orgId, orgId))
        .orderBy(asc(schema.ticketEvents.id)),
      tasks: await tx
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.orgId, orgId))
        .orderBy(asc(schema.tasks.id)),
      // communications
      announcements: await tx
        .select()
        .from(schema.announcements)
        .where(eq(schema.announcements.orgId, orgId))
        .orderBy(asc(schema.announcements.id)),
      notifications: await tx
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.orgId, orgId))
        .orderBy(asc(schema.notifications.id)),
      // communications part 2
      scheduledAnnouncements: await tx
        .select()
        .from(schema.scheduledAnnouncements)
        .where(eq(schema.scheduledAnnouncements.orgId, orgId))
        .orderBy(asc(schema.scheduledAnnouncements.id)),
      emailDeliveries: await tx
        .select()
        .from(schema.emailDeliveries)
        .where(eq(schema.emailDeliveries.orgId, orgId))
        .orderBy(asc(schema.emailDeliveries.id)),
      notificationPreferences: await tx
        .select()
        .from(schema.notificationPreferences)
        .where(eq(schema.notificationPreferences.orgId, orgId))
        .orderBy(asc(schema.notificationPreferences.userId)),
      invitations: await tx
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.orgId, orgId))
        .orderBy(asc(schema.invitations.id)),
      // billing
      billingSettings: await tx
        .select()
        .from(schema.billingSettings)
        .where(eq(schema.billingSettings.orgId, orgId))
        .orderBy(asc(schema.billingSettings.propertyId)),
      chargeTemplates: await tx
        .select()
        .from(schema.chargeTemplates)
        .where(eq(schema.chargeTemplates.orgId, orgId))
        .orderBy(asc(schema.chargeTemplates.id)),
      stayCharges: await tx
        .select()
        .from(schema.stayCharges)
        .where(eq(schema.stayCharges.orgId, orgId))
        .orderBy(asc(schema.stayCharges.id)),
      invoiceCorrections: await tx
        .select()
        .from(schema.invoiceCorrections)
        .where(eq(schema.invoiceCorrections.orgId, orgId))
        .orderBy(asc(schema.invoiceCorrections.id)),
      cycleRuns: await tx
        .select()
        .from(schema.cycleRuns)
        .where(eq(schema.cycleRuns.orgId, orgId))
        .orderBy(asc(schema.cycleRuns.id)),
      invoices: await tx
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.orgId, orgId))
        .orderBy(asc(schema.invoices.id)),
      invoiceLines: await tx
        .select()
        .from(schema.invoiceLines)
        .where(eq(schema.invoiceLines.orgId, orgId))
        .orderBy(asc(schema.invoiceLines.id)),
      ledgerEntries: await tx
        .select()
        .from(schema.ledgerEntries)
        .where(eq(schema.ledgerEntries.orgId, orgId))
        .orderBy(asc(schema.ledgerEntries.id)),
      jobs: await tx
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.orgId, orgId))
        .orderBy(asc(schema.jobs.id)),
      // subscriptions part 2
      subscription: await tx
        .select()
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.orgId, orgId)),
      // dashboard-and-reports
      expenses: await tx
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.orgId, orgId))
        .orderBy(asc(schema.expenses.id)),
      reportExports: await tx
        .select()
        .from(schema.reportExports)
        .where(eq(schema.reportExports.orgId, orgId))
        .orderBy(asc(schema.reportExports.id)),
      orgExports: await tx
        .select()
        .from(schema.orgExports)
        .where(eq(schema.orgExports.orgId, orgId))
        .orderBy(asc(schema.orgExports.id)),
      // bulk-import
      importBatches: await tx
        .select()
        .from(schema.importBatches)
        .where(eq(schema.importBatches.orgId, orgId))
        .orderBy(asc(schema.importBatches.id)),
      importRows: await tx
        .select()
        .from(schema.importRows)
        .where(eq(schema.importRows.orgId, orgId))
        .orderBy(asc(schema.importRows.id)),
      audit: (
        await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from audit_log where org_id = ${orgId}`,
        )
      ).rows[0]!.n,
    }),
    database,
  );
  const sessions = await database
    .select()
    .from(schema.session)
    .where(inArray(schema.session.userId, [w.b.ownerId, w.b.wardenId]))
    .orderBy(asc(schema.session.id));
  return { ...tenant, sessions };
}

describe("tenant isolation of every server action (AC15)", () => {
  let world: World;

  beforeAll(async () => {
    const a = await newOrg("alpha");
    const b = await newOrg("beta");
    const ownerSessionId = await newSession(a.ownerId);
    const wardenId = await newPerson("beta-warden");
    const wardenMembershipId = await addMembership(b.orgId, wardenId, "warden");
    const bOwner = await ctxOf(b.ownerId, b.slug);
    const { propertyId } = await createProperty(bOwner, PROPERTY, inventoryDeps);
    const { roomTypeId } = await upsertRoomType(
      bOwner,
      { propertyId, name: "Double", capacity: 2 },
      inventoryDeps,
    );
    const room = await createRoom(bOwner, { propertyId, number: "1", roomTypeId }, inventoryDeps);
    const { invitationId } = await inviteStaff(
      bOwner,
      { email: freshEmail("beta-invitee"), role: "accountant" },
      invitationDeps,
    );
    // --- track A (residents) ---
    const { residentId } = await createResident(
      bOwner,
      { fullName: "Beta Resident", phone: "9876543210", preferredPropertyId: propertyId },
      residentDeps,
    );
    const documentId = await uploadedDocument(bOwner, residentId);
    const aOwner = await ctxOf(a.ownerId, a.slug);
    const aResident = await acceptedResident(a, aOwner);
    // --- end track A ---
    // --- track B (subscriptions-and-support) ---
    const { caseId } = await openCase(
      bOwner,
      { subject: "Beta question", message: "Hello" },
      supportDeps,
    );
    const sweepOp = await sweepOperator("grant-target");
    const { grantId } = await grantSupportAccess(
      bOwner,
      { email: sweepOp.email, hours: 1, reason: "Sweep" },
      supportAccessDeps,
    );
    // --- end track B ---
    // feature 8 (maintenance): a ticket with a photo, and a task, in org B
    const { ticketId } = await createTicket(
      bOwner,
      { ...TICKET, propertyId, idempotencyKey: randomUUID() },
      maintenanceDeps,
    );
    const ticketPhotoId = await uploadedTicketPhoto(bOwner, ticketId);
    const { taskId } = await createTask(
      bOwner,
      {
        propertyId,
        title: "Beta task",
        assigneeMembershipId: wardenMembershipId,
        dueOn: "2026-12-10",
        idempotencyKey: randomUUID(),
      },
      maintenanceDeps,
    );
    // billing: a stay of org B billed by a run, so there is a run and an invoice to point at
    const billedResident = await createResident(
      bOwner,
      { fullName: "Beta Billed", phone: "9876543299", preferredPropertyId: propertyId },
      residentDeps,
    );
    const billedStay = await placeStay(b, {
      propertyId,
      bedId: room.bedIds[1]!,
      residentId: billedResident.residentId,
      from: "2026-12-01",
    });
    const { templateId } = await upsertChargeTemplate(
      bOwner,
      { propertyId, name: "Beta food plan", kind: "fee", monthlyPaise: 100_000 },
      billingDeps,
    );
    const { stayChargeId } = await addStayCharge(
      bOwner,
      {
        stayId: billedStay.stayId,
        templateId,
        effectiveFrom: "2026-12-15",
        idempotencyKey: randomUUID(),
      },
      billingDeps,
    );
    const { runId } = await runCycle(b, bOwner, propertyId, "2026-12-01", clockOn("2026-12-07"));
    const invoiceId = (await invoicesOf(b))[0]!.id;
    // payments-and-ledger: a cash payment of org B's billed resident
    const { paymentId } = await recordOfflinePayment(
      bOwner,
      {
        residentId: billedResident.residentId,
        propertyId,
        amountPaise: 1000,
        method: "cash",
        receivedOn: "2026-12-07",
        idempotencyKey: randomUUID(),
      },
      billingDeps,
    );
    const waiting = await createAdjustment(
      bOwner,
      {
        invoiceId,
        lineKind: "rent",
        amountPaise: 2_600_000,
        reason: "Sweep",
        idempotencyKey: randomUUID(),
      },
      billingDeps,
    );
    if (waiting.status !== "pending_approval") throw new Error("expected a pending correction");
    // communications: an announcement to org B's wardens, and the notification it wrote
    const published = await publishAnnouncement(
      bOwner,
      {
        propertyIds: [propertyId],
        roles: ["warden"],
        title: "Beta notice",
        body: "Beta only",
        urgent: false,
        idempotencyKey: randomUUID(),
      },
      commsDeps,
    );
    const { scheduledAnnouncementId: scheduledId } = await scheduleAnnouncement(
      bOwner,
      {
        propertyIds: [propertyId],
        roles: ["warden"],
        title: "Beta schedule",
        body: "Beta only, later",
        urgent: false,
        idempotencyKey: randomUUID(),
        publishAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      commsDeps,
    );
    const [notification] = (
      await withTenant(
        { orgId: b.orgId },
        (tx) =>
          tx.execute<{ id: string }>(
            sql`select id from notifications where announcement_id = ${published.announcementId}::uuid`,
          ),
        database,
      )
    ).rows;
    // subscriptions part 2: a ready organisation export in org B
    const { exportId } = await requestOrgExport(bOwner, exportDeps);
    // checkout-and-settlement: a notice on org B's checked-in stay
    const { noticeId } = await submitNotice(
      bOwner,
      { stayId: billedStay.stayId, reason: "Sweep", idempotencyKey: randomUUID() },
      { database },
    );
    const settlement = await prepareSettlement(
      bOwner,
      { stayId: billedStay.stayId, inspection: { items: [] }, deductions: [] },
      { database },
    );
    const evidence = await requestSettlementEvidenceUpload(
      bOwner,
      {
        settlementId: settlement.settlementId,
        fileName: "evidence.png",
        contentType: "image/png",
        sizeBytes: 10,
      },
      settleDeps,
    );
    // bulk-import: a batch of org B waiting for its file
    const importBatchId = (
      await requestImportUpload(
        bOwner,
        {
          kind: "residents",
          propertyId,
          fileName: "beta.csv",
          contentType: "text/csv",
          sizeBytes: 10,
        },
        importSweepDeps,
      )
    ).batchId;
    world = {
      a: {
        ...a,
        ownerCtx: await ctxOf(a.ownerId, a.slug, ownerSessionId),
        ownerSessionId,
        residentCtx: aResident.ctx,
      },
      b: {
        ...b,
        wardenId,
        wardenMembershipId,
        propertyId,
        roomTypeId,
        roomId: room.roomId,
        bedId: room.bedIds[0]!,
        invitationId,
        residentId,
        documentId,
        caseId,
        grantId,
        ticketId,
        ticketPhotoId,
        taskId,
        runId,
        invoiceId,
        paymentId,
        templateId,
        stayId: billedStay.stayId,
        stayChargeId,
        correctionId: waiting.correctionId,
        announcementId: published.announcementId,
        scheduledId,
        notificationId: notification!.id,
        exportId,
        noticeId,
        settlementId: settlement.settlementId,
        evidenceDocumentId: evidence.documentId,
        importBatchId,
        ownerSessionId: await newSession(b.ownerId),
      },
    };
    // feature 4 (allocation): an expected arrival in org B, the target of the stay actions
    await foreignStayOf(world.b);
    // dashboard-and-reports: an expense, its receipt and an export in org B
    await foreignReportsOf(world.b);
  });

  // AC15: the list below is complete, so a new action can't skip the sweep.
  it("lists every server action in src/app", () => {
    expect(serverActionsInApp()).toEqual(Object.keys(SERVER_ACTIONS).sort());
  });

  // AC15: the gate every organisation action passes first: org B's slug is a 404 for A's owner.
  it("getCtx with org B's slug answers not-found for a member of org A only", async () => {
    const result = await resolveCtx(
      database,
      {
        sessionId: world.a.ownerSessionId,
        userId: world.a.ownerId,
        name: "alpha",
        email: "alpha@session.example",
        emailVerified: true,
        twoFactorEnabled: true,
        activeMembershipId: null,
      },
      world.b.slug,
    );
    expect(result).toEqual({ status: "not-found" });
  });

  const withIds = Object.entries(SERVER_ACTIONS).filter(
    (entry): entry is [string, Extract<IsolationCase, { foreignIds: unknown }>] =>
      "foreignIds" in entry[1],
  );

  // AC15: one case per action that takes an id; org B is byte-for-byte unchanged afterwards.
  it.each(withIds)("%s with org B's ids is refused and changes nothing there", async (_, c) => {
    const before = await snapshotOf(world);
    expect(await codeOf(c.foreignIds(world))).toBe(c.expected);
    expect(await snapshotOf(world)).toEqual(before);
  });

  // --- track A (residents): GET /api/documents/:id is not a server action, so it is listed here ---
  it("GET /api/documents/:id (authorizeDownload) with org B's document is NOT_FOUND", async () => {
    const before = await snapshotOf(world);
    expect(
      await codeOf(authorizeDownload(world.a.ownerCtx, world.b.documentId, residentDeps)),
    ).toBe("NOT_FOUND");
    expect(await snapshotOf(world)).toEqual(before);
  });
  // --- end track A ---

  // dashboard-and-reports: the two new routes are not server actions either
  it("GET /api/expense-receipts/:id and GET /api/exports/:id with org B's ids are NOT_FOUND for org A's owner", async () => {
    const before = await snapshotOf(world);
    const foreign = await foreignReportsOf(world.b);
    expect(
      await codeOf(
        authorizeExpenseReceiptDownload(
          world.a.ownerCtx,
          foreign.receiptDocumentId,
          reportSweepDeps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(authorizeExportDownload(world.a.ownerCtx, foreign.exportId, reportSweepDeps())),
    ).toBe("NOT_FOUND");
    expect(await snapshotOf(world)).toEqual(before);
  });

  // dashboard-and-reports: tenant isolation, layer 2, for the two tables
  it("expenses and report_exports have RLS enabled and forced with tenant_isolation", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const { rows } = await admin.query<{
        name: string;
        enabled: boolean;
        forced: boolean;
        policies: string[];
      }>(
        `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}') as policies
           from pg_class c left join pg_policy p on p.polrelid = c.oid
          where c.relname in ('expenses', 'report_exports') and c.relkind = 'r' group by c.relname, c.relrowsecurity,
                c.relforcerowsecurity order by c.relname`,
      );
      expect(rows).toEqual([
        { name: "expenses", enabled: true, forced: true, policies: ["tenant_isolation"] },
        { name: "report_exports", enabled: true, forced: true, policies: ["tenant_isolation"] },
      ]);
    } finally {
      await admin.end();
    }
  });

  // dashboard-and-reports: org A can't read, insert for or update org B's rows
  it("org A's tenant can't read, insert for or update org B's expenses and report exports", async () => {
    const foreign = await foreignReportsOf(world.b);
    const asA = <T>(fn: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>) =>
      withTenant({ orgId: world.a.orgId }, fn, database);
    const seen = await asA(async (tx) => ({
      expenses: (await tx.execute(sql`select id from expenses where id = ${foreign.expenseId}`))
        .rows,
      exports: (await tx.execute(sql`select id from report_exports where id = ${foreign.exportId}`))
        .rows,
    }));
    expect(seen).toEqual({ expenses: [], exports: [] });
    await expect(
      asA((tx) =>
        tx.execute(sql`insert into expenses (org_id, property_id, category, vendor, amount_paise,
                                              spent_on, mode, recorded_by, idempotency_key)
                       values (${world.b.orgId}, ${world.b.propertyId}, 'other', 'x', 1,
                               '2026-01-01', 'cash', ${world.a.ownerId}, ${randomUUID()})`),
      ),
    ).rejects.toThrow();
    const updated = await asA((tx) =>
      tx.execute(sql`update report_exports set status = 'failed' where id = ${foreign.exportId}`),
    );
    expect(updated.rowCount).toBe(0);
    // org A's session can't update org B's expense either: no row matches, B is unchanged.
    const readExpense = () =>
      withTenant(
        { orgId: world.b.orgId },
        async (tx) =>
          (
            await tx.execute(
              sql`select row_to_json(e)::text as j from expenses e where id = ${foreign.expenseId}`,
            )
          ).rows,
        database,
      );
    const beforeExpense = await readExpense();
    expect(beforeExpense).toHaveLength(1);
    const touched = await asA((tx) =>
      tx.execute(
        sql`update expenses set voided_at = now(), voided_by = ${world.a.ownerId},
                                void_reason = 'cross-tenant' where id = ${foreign.expenseId}`,
      ),
    );
    expect(touched.rowCount).toBe(0);
    await expect(
      asA((tx) =>
        tx.execute(sql`update expenses set amount_paise = 1 where id = ${foreign.expenseId}`),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });
    expect(await readExpense()).toEqual(beforeExpense);
  });

  // subscriptions part 2: GET /api/org-exports/:id is not a server action either
  it("GET /api/org-exports/:id (exportDownload) with org B's export is NOT_FOUND, even for org A's owner", async () => {
    const before = await snapshotOf(world);
    expect(await codeOf(exportDownload(world.a.ownerCtx, world.b.exportId, exportDeps))).toBe(
      "NOT_FOUND",
    );
    expect(await snapshotOf(world)).toEqual(before);
  });

  // subscriptions part 2: closing an organisation touches that organisation only
  it("closing and reopening org C leaves org B byte-for-byte unchanged", async () => {
    const c = await newOrg("closed-neighbour");
    const before = await snapshotOf(world);
    const cOwner = await ctxOf(c.ownerId, c.slug);
    await requestClosure(cOwner, { confirmSlug: c.slug }, closureDeps);
    expect(await snapshotOf(world)).toEqual(before);
    await reopenOrganisation(await ctxOf(c.ownerId, c.slug), closureDeps);
    expect(await snapshotOf(world)).toEqual(before);
    // The slug of another organisation never closes the caller's own.
    expect(await codeOf(requestClosure(cOwner, { confirmSlug: world.b.slug }, closureDeps))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await snapshotOf(world)).toEqual(before);
  });

  // feature 8 (maintenance): GET /api/ticket-photos/:id is not a server action either
  it("GET /api/ticket-photos/:id (authorizeTicketPhotoDownload) with org B's photo is NOT_FOUND", async () => {
    const before = await snapshotOf(world);
    for (const ctx of [world.a.ownerCtx, world.a.residentCtx]) {
      expect(
        await codeOf(authorizeTicketPhotoDownload(ctx, world.b.ticketPhotoId, maintenanceDeps)),
      ).toBe("NOT_FOUND");
    }
    expect(await snapshotOf(world)).toEqual(before);
  });

  // feature 8 (maintenance): the reads behind the pages take ids too
  it("the maintenance reads with org B's ids are NOT_FOUND, and the lists never show org B's work", async () => {
    const before = await snapshotOf(world);
    expect(
      await codeOf(getTicket(world.a.ownerCtx, { ticketId: world.b.ticketId }, maintenanceDeps)),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        listAssignees(world.a.ownerCtx, { propertyId: world.b.propertyId }, maintenanceDeps),
      ),
    ).toBe("NOT_FOUND");
    const found = await listTickets(world.a.ownerCtx, { status: "all" }, maintenanceDeps);
    expect(found.tickets.map((t) => t.id)).not.toContain(world.b.ticketId);
    const tasks = await listTasks(world.a.ownerCtx, { status: "all" }, maintenanceDeps);
    expect(tasks.tasks.map((t) => t.id)).not.toContain(world.b.taskId);
    expect(await snapshotOf(world)).toEqual(before);
  });

  // billing: the reads behind the pages take ids too
  it("the billing reads with org B's ids are NOT_FOUND, and the lists never show org B's invoices", async () => {
    const before = await snapshotOf(world);
    expect(
      await codeOf(getInvoice(world.a.ownerCtx, { invoiceId: world.b.invoiceId }, billingDeps)),
    ).toBe("NOT_FOUND");
    expect(await codeOf(getRun(world.a.ownerCtx, { runId: world.b.runId }, billingDeps))).toBe(
      "NOT_FOUND",
    );
    const found = await listInvoices(world.a.ownerCtx, {}, billingDeps);
    expect(found.invoices.map((i) => i.id)).not.toContain(world.b.invoiceId);
    expect(await snapshotOf(world)).toEqual(before);
  });

  // AC14 (communications part 2): the reads behind the reminder pages take ids too; the
  // cancel case uses org B's real scheduled row, left untouched (the snapshot holds it)
  it("the reminder and schedule reads with org B's ids are NOT_FOUND and never list org B's rows", async () => {
    const before = await snapshotOf(world);
    expect(
      await codeOf(reminderLog(world.a.ownerCtx, { invoiceId: world.b.invoiceId }, commsDeps)),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        retryReminderEmails(world.a.ownerCtx, { invoiceId: world.b.invoiceId }, commsDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        cancelScheduledAnnouncement(
          world.a.ownerCtx,
          { scheduledAnnouncementId: world.b.scheduledId },
          commsDeps,
        ),
      ),
    ).toBe("NOT_FOUND");
    const failures = await listReminderFailures(world.a.ownerCtx, {}, commsDeps);
    expect(failures.failures.map((f) => f.invoiceId)).not.toContain(world.b.invoiceId);
    const scheduled = await listScheduledAnnouncements(world.a.ownerCtx, {}, commsDeps);
    expect(scheduled.scheduled.every((s) => s.id !== world.b.scheduledId)).toBe(true);
    expect(await snapshotOf(world)).toEqual(before);
  });

  // AC14 (communications part 2): forced RLS and the grants of `scheduled_announcements`, and
  // what job payloads hold
  it("scheduled_announcements has forced RLS, no delete, immutable text, and job payloads hold ids only", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const rls = await admin.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'scheduled_announcements'`,
      );
      expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policy = await admin.query<{ policyname: string }>(
        `select policyname from pg_policies where tablename = 'scheduled_announcements'`,
      );
      expect(policy.rows.map((r) => r.policyname)).toEqual(["tenant_isolation"]);
    } finally {
      await admin.end();
    }
    const site = await propertyOf();
    const owner = await ctxOf(site.org.ownerId, site.org.slug);
    const { scheduledAnnouncementId: id } = await scheduleAnnouncement(
      owner,
      {
        propertyIds: [site.propertyId],
        roles: ["warden"],
        title: "Immutable",
        body: "Immutable body",
        urgent: false,
        idempotencyKey: randomUUID(),
        publishAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      commsDeps,
    );
    const attempt = (statement: ReturnType<typeof sql>) =>
      withTenant({ orgId: site.org.orgId }, (tx) => tx.execute(statement), database).then(
        () => "ok",
        (error: Error) => String((error.cause as Error | undefined)?.message ?? error.message),
      );
    expect(await attempt(sql`delete from scheduled_announcements where id = ${id}::uuid`)).toMatch(
      /permission denied/,
    );
    for (const column of [
      "property_ids = array[]::uuid[]",
      "audience_roles = array['owner']",
      "urgent = true",
      "publish_at = now()",
    ]) {
      expect(
        await attempt(
          sql`update scheduled_announcements set ${sql.raw(column)} where id = ${id}::uuid`,
        ),
      ).toMatch(/permission denied/);
    }
    expect(
      await attempt(
        sql`update scheduled_announcements set title = 'Changed' where id = ${id}::uuid`,
      ),
    ).toMatch(/never changes/);
    expect(
      await attempt(
        sql`update scheduled_announcements set title = 'Removed', body = 'Removed' where id = ${id}::uuid`,
      ),
    ).toMatch(/never changes/);

    // Job payloads of the three new types: ids and dates only.
    const { rows } = await withTenant(
      { orgId: site.org.orgId },
      (tx) =>
        tx.execute<{ type: string; payload: Record<string, unknown> }>(
          sql`select type, payload from jobs where type in
               ('communications.email_dispatch', 'communications.dues_reminders', 'communications.publish_scheduled')`,
        ),
      database,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const [name, value] of Object.entries(row.payload)) {
        expect(["date", "scheduledAnnouncementId", "afterId"]).toContain(name);
        expect(String(value)).toMatch(/^[0-9a-f-]{36}$|^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  // billing: GET /api/invoices/:id/pdf and the portal reads are not server actions either
  it("GET /api/invoices/:id/pdf (invoicePdfUrl) and the portal's getOwnInvoice with org B's invoice are NOT_FOUND", async () => {
    const before = await snapshotOf(world);
    for (const ctx of [world.a.ownerCtx, world.a.residentCtx]) {
      expect(
        await codeOf(
          invoicePdfUrl(ctx, { invoiceId: world.b.invoiceId }, { ...billingDeps, storage }),
        ),
      ).toBe("NOT_FOUND");
    }
    expect(
      await codeOf(
        getOwnInvoice(world.a.residentCtx, { invoiceId: world.b.invoiceId }, billingDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(await snapshotOf(world)).toEqual(before);
  });

  // billing (AC24): every table of the feature is a tenant table with RLS enabled and forced
  it("the billing tables have RLS enabled and forced with tenant_isolation", async () => {
    const names = [
      "billing_settings",
      "charge_templates",
      "cycle_runs",
      "invoice_corrections",
      "invoice_lines",
      "invoice_sequences",
      "invoices",
      "jobs",
      "ledger_entries",
      "ledger_transactions",
      "stay_charges",
    ];
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const { rows } = await admin.query<{
        name: string;
        enabled: boolean;
        forced: boolean;
        policies: string[];
      }>(
        `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}') as policies
           from pg_class c
           left join pg_policy p on p.polrelid = c.oid
          where c.relname = any($1) and c.relkind = 'r'
          group by c.relname, c.relrowsecurity, c.relforcerowsecurity
          order by c.relname`,
        [names],
      );
      expect(rows).toEqual(
        names.map((name) => ({
          name,
          enabled: true,
          forced: true,
          policies: ["tenant_isolation"],
        })),
      );
    } finally {
      await admin.end();
    }
  });

  // payments-and-ledger (AC25): the new tables are tenant tables with RLS enabled and forced
  it("the payments tables have RLS enabled and forced with tenant_isolation", async () => {
    const names = [
      "payment_allocations",
      "payment_events",
      "payments",
      "provider_settlements",
      "receipt_sequences",
    ];
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const { rows } = await admin.query<{
        name: string;
        enabled: boolean;
        forced: boolean;
        policies: string[];
      }>(
        `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}') as policies
           from pg_class c
           left join pg_policy p on p.polrelid = c.oid
          where c.relname = any($1) and c.relkind = 'r'
          group by c.relname, c.relrowsecurity, c.relforcerowsecurity
          order by c.relname`,
        [names],
      );
      expect(rows).toEqual(
        names.map((name) => ({
          name,
          enabled: true,
          forced: true,
          policies: ["tenant_isolation"],
        })),
      );
    } finally {
      await admin.end();
    }
  });

  // payments-and-ledger (AC25): the reads and routes take org B's ids and answer NOT_FOUND
  it("receipts, proofs, statements and payment reads with org B's ids are NOT_FOUND, and change nothing", async () => {
    const before = await snapshotOf(world);
    const storageDeps = { ...billingDeps, storage };
    for (const ctx of [world.a.ownerCtx, world.a.residentCtx]) {
      expect(await codeOf(receiptPdfUrl(ctx, { paymentId: world.b.paymentId }, storageDeps))).toBe(
        "NOT_FOUND",
      );
      expect(await codeOf(authorizeProofDownload(ctx, world.b.documentId, storageDeps))).toBe(
        "NOT_FOUND",
      );
    }
    expect(
      await codeOf(
        residentStatement(world.a.ownerCtx, { residentId: world.b.residentId }, billingDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(getPayment(world.a.ownerCtx, { paymentId: world.b.paymentId }, billingDeps)),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        getOwnPayment(world.a.residentCtx, { paymentId: world.b.paymentId }, billingDeps),
      ),
    ).toBe("NOT_FOUND");
    expect(await snapshotOf(world)).toEqual(before);
  });

  // feature 8 (maintenance): the new tables are tenant tables with RLS enabled and forced
  it("tickets, ticket_events and tasks have RLS enabled and forced with tenant_isolation", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const { rows } = await admin.query<{
        name: string;
        enabled: boolean;
        forced: boolean;
        policies: string[];
      }>(
        `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}') as policies
           from pg_class c
           left join pg_policy p on p.polrelid = c.oid
          where c.relname in ('tickets', 'ticket_events', 'tasks') and c.relkind = 'r'
          group by c.relname, c.relrowsecurity, c.relforcerowsecurity
          order by c.relname`,
      );
      expect(rows).toEqual(
        ["tasks", "ticket_events", "tickets"].map((name) => ({
          name,
          enabled: true,
          forced: true,
          policies: ["tenant_isolation"],
        })),
      );
    } finally {
      await admin.end();
    }
  });

  // communications
  // The reads behind the pages take ids too, and the lists never show another organisation's.
  it("the communications reads with org B's ids are NOT_FOUND, and never list org B's rows", async () => {
    const a = world;
    const before = await snapshotOf(a);
    const owner = a.a.ownerCtx;
    for (const call of [
      () => getAnnouncement(owner, { announcementId: a.b.announcementId }, commsDeps),
      () => deliverySummary(owner, { announcementId: a.b.announcementId }, commsDeps),
      () => listFailures(owner, { announcementId: a.b.announcementId }, commsDeps),
      () => getNotification(owner, { notificationId: a.b.notificationId }, commsDeps),
    ]) {
      expect(await codeOf(call())).toBe("NOT_FOUND");
    }
    const list = await listAnnouncements(owner, {}, commsDeps);
    expect(list.announcements.map((x) => x.id)).not.toContain(a.b.announcementId);
    const inbox = await listInbox(owner, {}, commsDeps);
    expect(inbox.items.map((x) => x.id)).not.toContain(a.b.notificationId);
    expect(await unreadCount(owner, commsDeps)).toBe(0);
    expect(await snapshotOf(a)).toEqual(before);
  });

  it("the five communications tables have RLS enabled and forced with tenant_isolation", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const tables = [
        "announcement_properties",
        "announcements",
        "email_deliveries",
        "notification_preferences",
        "notifications",
      ];
      const { rows } = await admin.query<{
        name: string;
        enabled: boolean;
        forced: boolean;
        policies: string[];
      }>(
        `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                coalesce(array_agg(p.polname::text) filter (where p.polname is not null), '{}') as policies
           from pg_class c
           left join pg_policy p on p.polrelid = c.oid
          where c.relname = any($1) and c.relkind = 'r'
          group by c.relname, c.relrowsecurity, c.relforcerowsecurity
          order by c.relname`,
        [tables],
      );
      expect(rows).toEqual(
        tables.map((name) => ({
          name,
          enabled: true,
          forced: true,
          policies: ["tenant_isolation"],
        })),
      );
    } finally {
      await admin.end();
    }
  });

  // As app_rw: nothing is deleted, an announcement is never updated, and a notification only
  // changes its read_at.
  it("refuses DELETE on every communications table and UPDATE where the spec forbids it, as app_rw", async () => {
    const orgId = world.b.orgId;
    const denied = async (statement: ReturnType<typeof sql>) => {
      const error = await withTenant({ orgId }, (tx) => tx.execute(statement), database).then(
        () => null,
        (e: unknown) => e as { cause?: { code?: string } },
      );
      return error?.cause?.code ?? "allowed";
    };
    for (const table of [
      "announcements",
      "announcement_properties",
      "notifications",
      "email_deliveries",
      "notification_preferences",
    ]) {
      expect([
        table,
        await denied(sql`delete from ${sql.raw(table)} where org_id = ${orgId}`),
      ]).toEqual([table, "42501"]);
    }
    for (const column of ["title", "body", "urgent", "audience_roles", "recipient_count"]) {
      const value =
        column === "urgent"
          ? sql`true`
          : column === "recipient_count"
            ? sql`1`
            : column === "audience_roles"
              ? sql`array['owner']::text[]`
              : sql`'x'`;
      expect([
        column,
        await denied(
          sql`update announcements set ${sql.raw(column)} = ${value} where org_id = ${orgId}`,
        ),
      ]).toEqual([column, "42501"]);
    }
    expect(
      await denied(
        sql`update announcement_properties set property_id = property_id where org_id = ${orgId}`,
      ),
    ).toBe("42501");
    for (const column of ["title", "body", "link", "kind", "user_id", "dedup_key"]) {
      expect([
        column,
        await denied(
          sql`update notifications set ${sql.raw(column)} = ${sql.raw(column)} where org_id = ${orgId}`,
        ),
      ]).toEqual([column, "42501"]);
    }
  });
});

// AC10 (properties-and-inventory): the reads behind the pages take ids too. Another
// organisation's property is NOT_FOUND for each of them, and they change nothing.
describe("tenant isolation of the inventory reads (properties-and-inventory AC10)", () => {
  it("answers NOT_FOUND for another organisation's property and room type", async () => {
    const a = await newOrg("reads-a");
    const b = await newOrg("reads-b");
    const bOwner = await ctxOf(b.ownerId, b.slug);
    const { propertyId } = await createProperty(bOwner, PROPERTY, inventoryDeps);
    const { roomTypeId } = await upsertRoomType(
      bOwner,
      { propertyId, name: "Double", capacity: 2 },
      inventoryDeps,
    );
    const owner = await ctxOf(a.ownerId, a.slug);
    const reads: Record<string, () => Promise<unknown>> = {
      getProperty: () => getProperty(owner, { propertyId }, inventoryDeps),
      boardFor: () => boardFor(owner, { propertyId }, inventoryDeps),
      listStructure: () => listStructure(owner, { propertyId }, inventoryDeps),
      listRooms: () => listRooms(owner, { propertyId }, inventoryDeps),
      listRoomTypes: () => listRoomTypes(owner, { propertyId }, inventoryDeps),
      currentRate: () => currentRate(owner, { propertyId, roomTypeId }, inventoryDeps),
    };
    for (const [name, call] of Object.entries(reads)) {
      expect([name, await codeOf(call())]).toEqual([name, "NOT_FOUND"]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC20: one audit row per audited mutation, with everything it needs and nothing secret
// ---------------------------------------------------------------------------------------------

type AuditRow = {
  org_id: string;
  actor_user_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  reason: string | null;
  request_id: string | null;
};

/** The rows one request wrote in one organisation (each case runs under its own request id). */
async function rowsOfRequest(orgId: string, requestId: string): Promise<AuditRow[]> {
  return withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<AuditRow>(
          sql`select org_id, actor_user_id, actor_role, action, entity_type, entity_id, reason,
                     request_id
                from audit_log where org_id = ${orgId} and request_id = ${requestId}`,
        )
      ).rows,
    database,
  );
}

interface Expected {
  orgId: string;
  /** Null for the system (a job). */
  actor: { userId: string; role: Role } | null;
  entity: { type: string; id: string };
  reason?: string;
}

interface AuditCase {
  action: string;
  /** Runs the mutation; returns the row expected in each organisation it touches. */
  run: () => Promise<Expected[]>;
}

const AUDIT_CASES: AuditCase[] = [
  {
    action: "organization.created",
    run: async () => {
      const org = await newOrg("audit-signup");
      return [
        {
          orgId: org.orgId,
          actor: { userId: org.ownerId, role: "owner" },
          entity: { type: "organization", id: org.orgId },
        },
      ];
    },
  },
  {
    action: "invitation.created",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { invitationId } = await inviteStaff(
        owner,
        { email: freshEmail("created"), role: "warden" },
        invitationDeps,
      );
      return [ownerRow(org, "invitation", invitationId)];
    },
  },
  {
    action: "invitation.resent",
    run: async () => {
      const org = await auditOrg();
      const invitationId = await pendingInvitation(org);
      const owner = await ctxOf(org.ownerId, org.slug);
      await resendInvitation(owner, { invitationId }, invitationDeps);
      return [ownerRow(org, "invitation", invitationId)];
    },
  },
  {
    action: "invitation.revoked",
    run: async () => {
      const org = await auditOrg();
      const invitationId = await pendingInvitation(org);
      const owner = await ctxOf(org.ownerId, org.slug);
      await revokeInvitation(owner, { invitationId }, invitationDeps);
      return [ownerRow(org, "invitation", invitationId)];
    },
  },
  {
    action: "invitation.accepted",
    run: async () => {
      const org = await auditOrg();
      const email = freshEmail("accepts");
      const owner = await ctxOf(org.ownerId, org.slug);
      const { invitationId } = await inviteStaff(owner, { email, role: "warden" }, invitationDeps);
      request.id = nextRequestId();
      await acceptInvitation(
        { token: tokenFor(email), name: "New Warden", password: PASSWORD },
        { userId: null, client: `198.18.9.${next() % 250}` },
        invitationDeps,
      );
      const [created] = await database
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.email, email));
      return [
        {
          orgId: org.orgId,
          actor: { userId: created!.id, role: "warden" },
          entity: { type: "invitation", id: invitationId },
        },
      ];
    },
  },
  {
    action: "membership.role_changed",
    run: async () => {
      const org = await auditOrg();
      const membershipId = await addMembership(org.orgId, await newPerson("role"), "warden");
      const owner = await ctxOf(org.ownerId, org.slug);
      request.id = nextRequestId();
      await changeMemberRole(owner, { membershipId, role: "accountant" }, memberDeps);
      return [ownerRow(org, "membership", membershipId)];
    },
  },
  {
    action: "membership.scope_changed",
    run: async () => {
      const org = await auditOrg();
      const membershipId = await addMembership(org.orgId, await newPerson("scope"), "warden");
      const owner = await ctxOf(org.ownerId, org.slug);
      const { propertyId } = await createProperty(owner, PROPERTY, inventoryDeps);
      request.id = nextRequestId();
      await setMemberProperties(
        owner,
        { membershipId, allProperties: false, propertyIds: [propertyId] },
        memberDeps,
      );
      return [ownerRow(org, "membership", membershipId)];
    },
  },
  {
    action: "property.created",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { propertyId } = await createProperty(owner, PROPERTY, inventoryDeps);
      return [ownerRow(org, "property", propertyId)];
    },
  },
  {
    action: "property.updated",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { propertyId } = await createProperty(owner, PROPERTY, inventoryDeps);
      request.id = nextRequestId();
      await updateProperty(owner, { ...PROPERTY, propertyId, name: "Renamed" }, inventoryDeps);
      return [ownerRow(org, "property", propertyId)];
    },
  },
  {
    action: "property.archived",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { propertyId } = await createProperty(owner, PROPERTY, inventoryDeps);
      request.id = nextRequestId();
      await archiveProperty(owner, { propertyId, reason: "Closed down" }, inventoryDeps);
      return [{ ...ownerRow(org, "property", propertyId), reason: "Closed down" }];
    },
  },
  {
    action: "block.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const { blockId } = await upsertBlock(
        await ctxOf(org.ownerId, org.slug),
        { propertyId, name: "A" },
        inventoryDeps,
      );
      return [ownerRow(org, "block", blockId)];
    },
  },
  {
    action: "block.updated",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { blockId } = await upsertBlock(owner, { propertyId, name: "A" }, inventoryDeps);
      request.id = nextRequestId();
      await upsertBlock(owner, { propertyId, blockId, name: "B" }, inventoryDeps);
      return [ownerRow(org, "block", blockId)];
    },
  },
  {
    action: "floor.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const { floorId } = await upsertFloor(
        await ctxOf(org.ownerId, org.slug),
        { propertyId, label: "Ground", level: 0 },
        inventoryDeps,
      );
      return [ownerRow(org, "floor", floorId)];
    },
  },
  {
    action: "floor.updated",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { floorId } = await upsertFloor(
        owner,
        { propertyId, label: "Ground", level: 0 },
        inventoryDeps,
      );
      request.id = nextRequestId();
      await upsertFloor(owner, { propertyId, floorId, label: "Lower", level: -1 }, inventoryDeps);
      return [ownerRow(org, "floor", floorId)];
    },
  },
  {
    action: "room_type.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const { roomTypeId } = await upsertRoomType(
        await ctxOf(org.ownerId, org.slug),
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      return [ownerRow(org, "room_type", roomTypeId)];
    },
  },
  {
    action: "room_type.updated",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      request.id = nextRequestId();
      await upsertRoomType(
        owner,
        { propertyId, roomTypeId, name: "Double AC", capacity: 2, amenities: ["AC"] },
        inventoryDeps,
      );
      return [ownerRow(org, "room_type", roomTypeId)];
    },
  },
  {
    action: "rate_card.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      request.id = nextRequestId();
      const { rateCardId } = await setRateCard(
        owner,
        {
          propertyId,
          roomTypeId,
          monthlyRupees: 6000,
          depositRupees: 6000,
          effectiveFrom: "2026-12-01",
        },
        inventoryDeps,
      );
      return [ownerRow(org, "rate_card", rateCardId)];
    },
  },
  {
    action: "room.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      request.id = nextRequestId();
      const { roomId } = await createRoom(
        owner,
        { propertyId, number: "101", roomTypeId },
        inventoryDeps,
      );
      return [ownerRow(org, "room", roomId)];
    },
  },
  {
    action: "bed.added",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Quad", capacity: 4 },
        inventoryDeps,
      );
      const { roomId } = await createRoom(
        owner,
        { propertyId, number: "101", roomTypeId },
        inventoryDeps,
      );
      request.id = nextRequestId();
      await addBeds(
        owner,
        { propertyId, roomId, bedCodes: ["101-X"], confirmOverCapacity: true },
        inventoryDeps,
      );
      return [ownerRow(org, "room", roomId)];
    },
  },
  {
    action: "bed.archived",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      const { bedIds } = await createRoom(
        owner,
        { propertyId, number: "101", roomTypeId },
        inventoryDeps,
      );
      request.id = nextRequestId();
      await archiveBed(owner, { bedId: bedIds[0]!, reason: "Scrapped" }, inventoryDeps);
      return [{ ...ownerRow(org, "bed", bedIds[0]!), reason: "Scrapped" }];
    },
  },
  {
    action: "bed.condition_changed",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { roomTypeId } = await upsertRoomType(
        owner,
        { propertyId, name: "Double", capacity: 2 },
        inventoryDeps,
      );
      const { bedIds } = await createRoom(
        owner,
        { propertyId, number: "101", roomTypeId },
        inventoryDeps,
      );
      request.id = nextRequestId();
      await setBedCondition(
        owner,
        { bedId: bedIds[0]!, condition: "maintenance", reason: "Leaking tap" },
        inventoryDeps,
      );
      return [{ ...ownerRow(org, "bed", bedIds[0]!), reason: "Leaking tap" }];
    },
  },
  {
    action: "membership.revoked",
    run: async () => {
      const org = await auditOrg();
      const membershipId = await addMembership(org.orgId, await newPerson("gone"), "warden");
      const owner = await ctxOf(org.ownerId, org.slug);
      request.id = nextRequestId();
      await revokeMember(owner, { membershipId, reason: "Left the hostel" }, memberDeps);
      return [{ ...ownerRow(org, "membership", membershipId), reason: "Left the hostel" }];
    },
  },
  {
    action: "membership.role_switched",
    run: async () => {
      const org = await auditOrg();
      const userId = await newPerson("switcher");
      await addMembership(org.orgId, userId, "warden");
      const accountantId = await addMembership(org.orgId, userId, "accountant");
      const sessionId = await newSession(userId);
      const ctx = await ctxOf(userId, org.slug, sessionId);
      request.id = nextRequestId();
      await switchActiveRole({ ...ctx, sessionId }, { membershipId: accountantId }, memberDeps);
      return [
        {
          orgId: org.orgId,
          actor: { userId, role: ctx.role },
          entity: { type: "membership", id: accountantId },
        },
      ];
    },
  },
  {
    action: "mfa.enabled",
    run: () => userLevel("mfa.enabled"),
  },
  {
    action: "mfa.disabled",
    run: () => userLevel("mfa.disabled"),
  },
  {
    // KD5: a session the user ends is audited in each of their organisations.
    action: "session.ended",
    run: () => userLevel("session.ended"),
  },
  /* ===== track B: subscriptions-and-support (appended; see docs/plans/PARALLEL.md) ===== */
  {
    action: "subscription.plan_changed",
    run: () => platformChange("subscription.plan_changed"),
  },
  {
    action: "subscription.trial_extended",
    run: () => platformChange("subscription.trial_extended"),
  },
  {
    action: "subscription.renewed",
    run: () => platformChange("subscription.renewed"),
  },
  {
    action: "subscription.status_set",
    run: () => platformChange("subscription.status_set"),
  },
  {
    action: "support.case_opened",
    run: async () => {
      const org = await auditOrg();
      const { caseId } = await openCase(
        await ctxOf(org.ownerId, org.slug),
        { subject: "Sweep", message: "Body" },
        supportDeps,
      );
      return [ownerRow(org, "support_case", caseId)];
    },
  },
  {
    action: "support.message_posted",
    run: async () => {
      const { org, caseId, owner } = await caseOf();
      await replyToCase(owner, { caseId, body: "Reply" }, supportDeps);
      return [ownerRow(org, "support_case", caseId)];
    },
  },
  {
    action: "support.case_status_set",
    run: async () => {
      const { org, caseId } = await caseOf();
      await setCaseStatus(
        PLATFORM_ADMIN,
        { orgId: org.orgId, caseId, status: "resolved" },
        supportDeps,
      );
      return [
        {
          orgId: org.orgId,
          actor: { userId: PLATFORM_ADMIN.userId, role: "platform_admin" as unknown as Role },
          entity: { type: "support_case", id: caseId },
        },
      ];
    },
  },
  {
    action: "support.access_granted",
    run: async () => {
      const org = await auditOrg();
      const operator = await sweepOperator("granted");
      const { grantId } = await grantSupportAccess(
        await ctxOf(org.ownerId, org.slug),
        { email: operator.email, hours: 1, reason: "Audit case" },
        supportAccessDeps,
      );
      return [{ ...ownerRow(org, "support_access_grant", grantId), reason: "Audit case" }];
    },
  },
  {
    action: "support.access_revoked",
    run: async () => {
      const { org, grantId, owner } = await grantOf();
      await revokeSupportAccess(owner, { grantId }, supportAccessDeps);
      return [ownerRow(org, "support_access_grant", grantId)];
    },
  },
  {
    action: "support.accessed",
    run: async () => {
      const { org, grantId, operator } = await grantOf();
      const supportCtx = await ctxOf(operator.userId, org.slug);
      request.id = nextRequestId();
      await recordSupportAccess(supportCtx, supportAccessDeps);
      return [
        {
          orgId: org.orgId,
          actor: { userId: operator.userId, role: "support" as unknown as Role },
          entity: { type: "support_access_grant", id: grantId },
        },
      ];
    },
  },
  // --- track A (residents) ---
  {
    action: "resident.created",
    run: async () => {
      const org = await auditOrg();
      const { residentId } = await createResident(
        await ctxOf(org.ownerId, org.slug),
        { fullName: "Audit Resident", phone: "9000000010" },
        residentDeps,
      );
      return [ownerRow(org, "resident", residentId)];
    },
  },
  {
    action: "resident.updated",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit Resident", phone: "9000000010" },
        residentDeps,
      );
      request.id = nextRequestId();
      await updateResident(
        owner,
        { residentId, fullName: "Audit Renamed", phone: "9000000010" },
        residentDeps,
      );
      return [ownerRow(org, "resident", residentId)];
    },
  },
  {
    action: "resident.duplicate_confirmed",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      await createResident(owner, { fullName: "Audit Twin", phone: "9000000011" }, residentDeps);
      request.id = nextRequestId();
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit Twin", phone: "9000000011", confirmDuplicate: true },
        residentDeps,
      );
      return [ownerRow(org, "resident", residentId)];
    },
  },
  {
    action: "document.uploaded",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit Doc", phone: "9000000012" },
        residentDeps,
      );
      const documentId = await uploadedDocument(owner, residentId, "agreement", false);
      request.id = nextRequestId();
      await confirmUpload(owner, { documentId }, residentDeps);
      return [ownerRow(org, "document", documentId)];
    },
  },
  {
    action: "document.viewed",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit View", phone: "9000000013" },
        residentDeps,
      );
      const documentId = await uploadedDocument(owner, residentId);
      request.id = nextRequestId();
      await authorizeDownload(owner, documentId, residentDeps);
      return [ownerRow(org, "document", documentId)];
    },
  },
  {
    action: "resident.invited",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit Invite", phone: "9000000015", email: freshEmail("invite") },
        residentDeps,
      );
      request.id = nextRequestId();
      await inviteResident(
        { ...owner, orgName: "Sweep PG", isDemo: false },
        { residentId },
        inviteDeps,
      );
      return [ownerRow(org, "resident", residentId)];
    },
  },
  {
    action: "resident.onboarding_saved",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const resident = await acceptedResident(org, owner);
      request.id = nextRequestId();
      await saveOnboardingStep(
        resident.ctx,
        { residentId: resident.residentId, ...STEP1 },
        residentDeps,
      );
      return [
        {
          orgId: org.orgId,
          actor: { userId: resident.userId, role: "resident" as Role },
          entity: { type: "resident", id: resident.residentId },
        },
      ];
    },
  },
  {
    action: "resident.onboarding_submitted",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const resident = await acceptedResident(org, owner);
      const { residentId, ctx } = resident;
      await saveOnboardingStep(ctx, { residentId, ...STEP1 }, residentDeps);
      await uploadedDocument(ctx, residentId, "id_proof");
      await uploadedDocument(ctx, residentId, "agreement");
      await saveOnboardingStep(ctx, { residentId, step: 2, idDocType: "none" }, residentDeps);
      request.id = nextRequestId();
      await saveOnboardingStep(ctx, { residentId, step: 3, rulesAccepted: true }, residentDeps);
      return [
        {
          orgId: org.orgId,
          actor: { userId: resident.userId, role: "resident" as Role },
          entity: { type: "resident", id: residentId },
        },
      ];
    },
  },
  {
    action: "resident.verification_changed",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { residentId } = await createResident(
        owner,
        { fullName: "Audit Verify", phone: "9000000014" },
        residentDeps,
      );
      request.id = nextRequestId();
      await setVerificationStatus(
        owner,
        { residentId, status: "rejected", reason: "Blurred" },
        residentDeps,
      );
      return [{ ...ownerRow(org, "resident", residentId), reason: "Blurred" }];
    },
  },
  // --- end track A ---
  // feature 4 (allocation)
  {
    action: "stay.held",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await holdBed(
        f.owner,
        { residentId: f.residentId, bedId: f.bedIds[0]!, startDate: "2099-01-01", hours: 2 },
        allocationDeps,
      );
      return [ownerRow(f.org, "stay", stayId)];
    },
  },
  {
    action: "stay.assigned",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      return [ownerRow(f.org, "stay", stayId)];
    },
  },
  {
    action: "stay.cancelled",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      request.id = nextRequestId();
      await cancelAllocation(f.owner, { stayId, reason: "No-show" }, allocationDeps);
      return [{ ...ownerRow(f.org, "stay", stayId), reason: "No-show" }];
    },
  },
  {
    action: "stay.checked_in",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      request.id = nextRequestId();
      await checkIn(
        f.owner,
        { stayId, rulesAck: true, keysIssued: false, idempotencyKey: `audit-${run}-${next()}` },
        allocationDeps,
      );
      return [ownerRow(f.org, "stay", stayId)];
    },
  },
  {
    action: "stay.transferred",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      await checkIn(
        f.owner,
        {
          stayId,
          rulesAck: true,
          keysIssued: true,
          arrivalDate: "2026-01-01",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      request.id = nextRequestId();
      const moved = await transferResident(
        f.owner,
        {
          stayId,
          toBedId: f.bedIds[1]!,
          reason: "Quieter room",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      return [{ ...ownerRow(f.org, "stay", moved.stayId), reason: "Quieter room" }];
    },
  },
  // --- end feature 4 (allocation) ---
  // feature 8 (maintenance)
  {
    action: "ticket.created",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { ticketId } = await createTicket(
        owner,
        { ...TICKET, propertyId, idempotencyKey: randomUUID() },
        maintenanceDeps,
      );
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "ticket.assigned",
    run: async () => {
      const { org, ticketId, owner, warden } = await ticketOf();
      await assignTicket(
        owner,
        { ticketId, assigneeMembershipId: warden, fromStatus: "open" },
        maintenanceDeps,
      );
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "ticket.priority_changed",
    run: async () => {
      const { org, ticketId, owner } = await ticketOf();
      await setTicketPriority(owner, { ticketId, priority: "high" }, maintenanceDeps);
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "ticket.status_changed",
    run: async () => {
      const { org, ticketId, owner, warden } = await ticketOf();
      await assignTicket(
        owner,
        { ticketId, assigneeMembershipId: warden, fromStatus: "open" },
        maintenanceDeps,
      );
      request.id = nextRequestId();
      await updateTicketStatus(
        owner,
        { ticketId, fromStatus: "assigned", action: "start" },
        maintenanceDeps,
      );
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "ticket.reopened",
    run: async () => {
      const { org, ticketId, owner } = await ticketOf();
      await closeTicket(
        owner,
        { ticketId, fromStatus: "open", reason: "withdrawn" },
        maintenanceDeps,
      );
      request.id = nextRequestId();
      await reopenTicket(
        owner,
        { ticketId, fromStatus: "closed", reason: "It came back" },
        maintenanceDeps,
      );
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "ticket.photo_added",
    run: async () => {
      const { org, ticketId, owner } = await ticketOf();
      const upload = await requestTicketPhotoUpload(
        owner,
        { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: PNG_BYTES.length },
        maintenanceDeps,
      );
      await storage.acceptUpload(upload.upload.fields.token!, "image/png", PNG_BYTES);
      request.id = nextRequestId();
      await confirmTicketPhotoUpload(owner, { documentId: upload.documentId }, maintenanceDeps);
      return [ownerRow(org, "ticket", ticketId)];
    },
  },
  {
    action: "task.created",
    run: async () => {
      const { org, propertyId, owner, warden } = await ticketOf();
      const { taskId } = await createTask(
        owner,
        {
          propertyId,
          title: "Audit task",
          assigneeMembershipId: warden,
          dueOn: "2026-12-10",
          idempotencyKey: randomUUID(),
        },
        maintenanceDeps,
      );
      return [ownerRow(org, "task", taskId)];
    },
  },
  {
    action: "task.updated",
    run: async () => {
      const { org, propertyId, owner, warden } = await ticketOf();
      const { taskId } = await createTask(
        owner,
        {
          propertyId,
          title: "Audit task",
          assigneeMembershipId: warden,
          dueOn: "2026-12-10",
          idempotencyKey: randomUUID(),
        },
        maintenanceDeps,
      );
      request.id = nextRequestId();
      await updateTask(owner, { taskId, action: "done" }, maintenanceDeps);
      return [ownerRow(org, "task", taskId)];
    },
  },
  // billing
  {
    action: "billing_settings.updated",
    run: async () => {
      const site = await billingSite("audit-settings", { beds: 1 });
      request.id = nextRequestId();
      await setBillingSettings(
        site.org.ownerCtx,
        { propertyId: site.propertyId, cycleStartMonth: 7 },
        billingDeps,
      );
      return [ownerRow(site.org, "billing_settings", site.propertyId)];
    },
  },
  {
    action: "charge_template.saved",
    run: async () => {
      const site = await billingSite("audit-tpl", { beds: 1 });
      request.id = nextRequestId();
      const { templateId } = await upsertChargeTemplate(
        site.org.ownerCtx,
        { propertyId: site.propertyId, name: "Audit fee", kind: "fee", monthlyPaise: 10_000 },
        billingDeps,
      );
      return [ownerRow(site.org, "charge_template", templateId)];
    },
  },
  {
    action: "charge_template.archived",
    run: async () => {
      const site = await billingSite("audit-tpl2", { beds: 1 });
      const { templateId } = await upsertChargeTemplate(
        site.org.ownerCtx,
        { propertyId: site.propertyId, name: "Audit fee", kind: "fee", monthlyPaise: 10_000 },
        billingDeps,
      );
      request.id = nextRequestId();
      await archiveChargeTemplate(site.org.ownerCtx, { templateId }, billingDeps);
      return [ownerRow(site.org, "charge_template", templateId)];
    },
  },
  {
    action: "stay_charge.added",
    run: async () => {
      const site = await billingSite("audit-charge", { beds: 1 });
      const stay = await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2026-12-01",
      });
      request.id = nextRequestId();
      const { stayChargeId } = await addStayCharge(
        site.org.ownerCtx,
        {
          stayId: stay.stayId,
          kind: "extra",
          description: "Audit extra",
          monthlyPaise: 5_000,
          effectiveFrom: "2026-12-01",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      return [ownerRow(site.org, "stay_charge", stayChargeId)];
    },
  },
  {
    action: "stay_charge.ended",
    run: async () => {
      const site = await billingSite("audit-charge2", { beds: 1 });
      const stay = await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2026-12-01",
      });
      const { stayChargeId } = await addStayCharge(
        site.org.ownerCtx,
        {
          stayId: stay.stayId,
          kind: "extra",
          description: "Audit extra",
          monthlyPaise: 5_000,
          effectiveFrom: "2026-12-01",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      request.id = nextRequestId();
      await endStayCharge(
        site.org.ownerCtx,
        { stayChargeId, effectiveTo: "2027-01-01" },
        billingDeps,
      );
      return [ownerRow(site.org, "stay_charge", stayChargeId)];
    },
  },
  {
    action: "invoice.adjusted",
    run: async () => {
      const { site, invoice } = await invoicedSite("audit-adjust");
      request.id = nextRequestId();
      const outcome = await createAdjustment(
        site.org.ownerCtx,
        {
          invoiceId: invoice.id,
          lineKind: "fee",
          amountPaise: -1_000,
          reason: "Agreed with the resident",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      if (outcome.status !== "applied") throw new Error("expected applied");
      return [
        { ...ownerRow(site.org, "invoice", outcome.invoiceId), reason: "Agreed with the resident" },
      ];
    },
  },
  {
    action: "invoice.voided",
    run: async () => {
      const { site, invoice } = await invoicedSite("audit-void");
      request.id = nextRequestId();
      await voidInvoice(
        site.org.ownerCtx,
        { invoiceId: invoice.id, reason: "Entered twice" },
        billingDeps,
      );
      return [{ ...ownerRow(site.org, "invoice", invoice.id), reason: "Entered twice" }];
    },
  },
  {
    action: "correction.requested",
    run: async () => {
      const { site, invoice, accountant } = await invoicedSite("audit-request");
      request.id = nextRequestId();
      const outcome = await createAdjustment(
        accountant.ctx,
        {
          invoiceId: invoice.id,
          lineKind: "rent",
          amountPaise: 2_600_000,
          reason: "Big correction",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      if (outcome.status !== "pending_approval") throw new Error("expected pending");
      return [
        {
          orgId: site.org.orgId,
          actor: { userId: accountant.userId, role: "accountant" },
          entity: { type: "invoice_correction", id: outcome.correctionId },
          reason: "Big correction",
        },
      ];
    },
  },
  {
    action: "correction.approved",
    run: async () => {
      const { site, invoice, accountant } = await invoicedSite("audit-approve");
      const outcome = await createAdjustment(
        accountant.ctx,
        {
          invoiceId: invoice.id,
          lineKind: "rent",
          amountPaise: 2_600_000,
          reason: "Big correction",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      if (outcome.status !== "pending_approval") throw new Error("expected pending");
      request.id = nextRequestId();
      await approveCorrection(
        site.org.ownerCtx,
        { correctionId: outcome.correctionId, note: "Checked" },
        billingDeps,
      );
      return [
        {
          ...ownerRow(site.org, "invoice_correction", outcome.correctionId),
          reason: "Checked",
        },
      ];
    },
  },
  {
    action: "correction.rejected",
    run: async () => {
      const { site, invoice, accountant } = await invoicedSite("audit-reject");
      const outcome = await createAdjustment(
        accountant.ctx,
        {
          invoiceId: invoice.id,
          lineKind: "rent",
          amountPaise: 2_600_000,
          reason: "Big correction",
          idempotencyKey: randomUUID(),
        },
        billingDeps,
      );
      if (outcome.status !== "pending_approval") throw new Error("expected pending");
      request.id = nextRequestId();
      await rejectCorrection(
        site.org.ownerCtx,
        { correctionId: outcome.correctionId, reason: "Not agreed" },
        billingDeps,
      );
      return [
        {
          ...ownerRow(site.org, "invoice_correction", outcome.correctionId),
          reason: "Not agreed",
        },
      ];
    },
  },
  {
    action: "invoice.credited",
    run: async () => {
      const site = await billingSite("audit-credit", { beds: 1 });
      const stay = await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2027-01-01",
      });
      await runCycle(
        site.org,
        site.org.ownerCtx,
        site.propertyId,
        "2027-01-01",
        clockOn("2027-01-01"),
      );
      // The stay ends on 16 Jan, after January was billed.
      const admin = new Client({ connectionString: adminDatabaseUrl() });
      await admin.connect();
      try {
        await admin.query(
          "update stays set period = '[2027-01-01,2027-01-16)', status = 'ended' where id = $1",
          [stay.stayId],
        );
      } finally {
        await admin.end();
      }
      const clock = clockOn("2027-02-01");
      const started = await startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart: "2027-02-01" },
        { ...billDeps(clock), database },
      );
      await runJobs({
        budgetMs: 30_000,
        only: [started.jobId!],
        orgId: site.org.orgId,
        clock,
        database,
        limits: billDeps().limits,
        services: { limits: billDeps().limits },
      });
      request.id = started.jobId!;
      const credit = (await invoicesOf(site.org)).find((i) => i.kind === "adjustment")!;
      return [ownerRow(site.org, "invoice", credit.id)];
    },
  },
  {
    action: "invoice.late_fee_added",
    run: async () => {
      const site = await billingSite("audit-late", { beds: 1, graceDays: 5, lateFeeRupees: 200 });
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2027-02-01",
      });
      await runCycle(
        site.org,
        site.org.ownerCtx,
        site.propertyId,
        "2027-02-01",
        clockOn("2027-02-01"),
      );
      const invoice = (await invoicesOf(site.org))[0]!;
      const job = (
        await withTenant(
          site.org,
          (tx) =>
            tx.execute<{ id: string }>(
              sql`select id from jobs where type = 'billing.late_fee' and payload->>'invoiceId' = ${invoice.id}`,
            ),
          database,
        )
      ).rows[0]!;
      const clock = clockOn("2027-02-01");
      clock.set("2027-02-06T18:30:00Z");
      await runJobs({
        budgetMs: 30_000,
        only: [job.id],
        orgId: site.org.orgId,
        clock,
        database,
        limits: billDeps().limits,
        services: { limits: billDeps().limits },
      });
      request.id = job.id;
      const fee = (await invoicesOf(site.org)).find((i) => i.adjustment_reason === "late_fee")!;
      // The system acts: no user, no role.
      return [{ orgId: site.org.orgId, actor: null, entity: { type: "invoice", id: fee.id } }];
    },
  },
  {
    action: "cycle_run.started",
    run: async () => {
      const site = await billingSite("audit-run", { beds: 1 });
      request.id = nextRequestId();
      const { runId } = await startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart: "2026-12-01" },
        billingDeps,
      );
      return [ownerRow(site.org, "cycle_run", runId)];
    },
  },
  {
    action: "invoice.issued",
    run: async () => {
      const site = await billingSite("audit-invoice", { beds: 1 });
      await placeStay(site.org, {
        propertyId: site.propertyId,
        bedId: site.bedIds[0]!,
        from: "2026-12-01",
      });
      request.id = nextRequestId();
      const started = await startCycleRun(
        site.org.ownerCtx,
        { propertyId: site.propertyId, periodStart: "2026-12-01" },
        billingDeps,
      );
      await runJobs({
        budgetMs: 30_000,
        only: [started.jobId!],
        orgId: site.org.orgId,
        clock: billingDeps.clock,
        database,
        limits: billingDeps.limits,
        services: { limits: billingDeps.limits },
      });
      // A job's audit rows carry the job's id as their correlation id.
      request.id = started.jobId!;
      const [invoice] = await invoicesOf(site.org);
      return [ownerRow(site.org, "invoice", invoice!.id)];
    },
  },
  // communications
  {
    action: "announcement.published",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      await addMembership(org.orgId, await newPerson("audit-notice-warden"), "warden");
      request.id = nextRequestId();
      const { announcementId } = await publishAnnouncement(
        owner,
        {
          propertyIds: [propertyId],
          roles: ["warden"],
          title: "Audit notice",
          body: "Audit body",
          urgent: false,
          idempotencyKey: randomUUID(),
        },
        commsDeps,
      );
      return [ownerRow(org, "announcement", announcementId)];
    },
  },
  {
    action: "announcement.emails_retried",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      await addMembership(org.orgId, await newPerson("audit-retry-warden"), "warden");
      const { announcementId } = await publishAnnouncement(
        owner,
        {
          propertyIds: [propertyId],
          roles: ["warden"],
          title: "Audit retry",
          body: "Audit body",
          urgent: false,
          idempotencyKey: randomUUID(),
        },
        commsDeps,
      );
      request.id = nextRequestId();
      await retryFailedEmails(owner, { announcementId }, commsDeps);
      return [ownerRow(org, "announcement", announcementId)];
    },
  },
  {
    action: "notification.preference_changed",
    run: async () => {
      const org = await auditOrg();
      const owner = await ctxOf(org.ownerId, org.slug);
      await setNotificationPreference(
        owner,
        { kind: "announcement", channel: "email", enabled: false },
        commsDeps,
      );
      return [ownerRow(org, "notification_preference", org.ownerId)];
    },
  },
  // subscriptions part 2
  {
    action: "org_export.requested",
    run: async () => {
      const { org, exportId } = await exportOf();
      // The export's first transaction ran under the id taken before its storage was opened.
      request.id = exportRequestIds.first;
      return [ownerRow(org, "org_export", exportId)];
    },
  },
  {
    action: "org_export.ready",
    run: async () => {
      const { org, exportId } = await exportOf();
      return [ownerRow(org, "org_export", exportId)];
    },
  },
  {
    action: "org_export.failed",
    run: async () => {
      const { org, exportId, status } = await exportOf({ failing: true });
      expect(status).toBe("failed");
      return [ownerRow(org, "org_export", exportId)];
    },
  },
  {
    action: "org_export.downloaded",
    run: async () => {
      const { org, exportId, owner } = await exportOf();
      request.id = nextRequestId();
      await exportDownload(owner, exportId, exportDeps);
      return [ownerRow(org, "org_export", exportId)];
    },
  },
  {
    action: "org.closed",
    run: async () => {
      const org = await auditOrg();
      await requestClosure(
        await ctxOf(org.ownerId, org.slug),
        { confirmSlug: org.slug, reason: "Closing for the audit test" },
        closureDeps,
      );
      return [
        { ...ownerRow(org, "organization", org.orgId), reason: "Closing for the audit test" },
      ];
    },
  },
  {
    action: "org.reopened",
    run: async () => {
      const org = await auditOrg();
      await requestClosure(
        await ctxOf(org.ownerId, org.slug),
        { confirmSlug: org.slug },
        closureDeps,
      );
      request.id = nextRequestId();
      await reopenOrganisation(await ctxOf(org.ownerId, org.slug), closureDeps);
      return [ownerRow(org, "organization", org.orgId)];
    },
  },
  {
    // release AC7: the nightly reset retires the demo organisation as the system.
    action: "demo.retired",
    run: async () => {
      const site = {
        name: `Demo Sweep ${run}`,
        slug: `demo-sweep-${run}`,
        emailDomain: `${run}.demo-sweep.example`,
      };
      const seeded = await seedDemo(database, site);
      // The fresh organisation's seeds read their limits from the validated configuration.
      vi.stubEnv("DATABASE_URL", appDatabaseUrl());
      vi.stubEnv("APP_ENV", "test");
      request.id = nextRequestId();
      // The organisation was created today: the reset happens tomorrow.
      const result = await resetDemo({
        database,
        connections: pool,
        clock: fakeClock(new Date(Date.now() + 86_400_000)),
        storage,
        site,
        keepDays: 7,
      });
      expect(result.retiredOrgId).toBe(seeded.orgId);
      return [
        { orgId: seeded.orgId, actor: null, entity: { type: "organization", id: seeded.orgId } },
      ];
    },
  },
  {
    action: "org.purged",
    run: async () => {
      const org = await auditOrg();
      const closedAt = fakeClock("2026-01-01T00:00:00Z");
      await requestClosure(
        await ctxOf(org.ownerId, org.slug),
        { confirmSlug: org.slug },
        { ...closureDeps, clock: closedAt },
      );
      request.id = nextRequestId();
      await purgeOrganisation(
        {
          userId: `platform-sweep-${run}`,
          sessionId: "s",
          name: "Operator",
          email: "operator@platform.example",
          roles: ["platform_admin"],
        },
        { orgId: org.orgId, confirmSlug: org.slug },
        { database, storage, clock: fakeClock("2026-06-01T00:00:00Z") },
      );
      return [
        {
          orgId: org.orgId,
          actor: { userId: `platform-sweep-${run}`, role: "platform_admin" as unknown as Role },
          entity: { type: "organization", id: org.orgId },
        },
      ];
    },
  },
  // payments-and-ledger
  {
    action: "payment.reversed",
    run: async () => {
      const site = await paySite("audit-rev", 1);
      const resident = await payResident(site, 0);
      const paid = await pay(site, resident.residentId, 500, {}, "2026-12-07");
      request.id = nextRequestId();
      await reversePayment(
        site.accountant,
        { paymentId: paid.paymentId, reason: "Entered twice" },
        billingDeps,
      );
      return [
        {
          orgId: site.org.orgId,
          actor: { userId: site.accountantId, role: "accountant" as Role },
          entity: { type: "payment", id: paid.paymentId },
          reason: "Entered twice",
        },
      ];
    },
  },
  {
    action: "payment.started",
    run: async () => {
      const f = await pendingOnline("audit-started", () => {
        request.id = nextRequestId();
      });
      return [
        {
          orgId: f.site.org.orgId,
          actor: { userId: f.resident.userId, role: "resident" as Role },
          entity: { type: "payment", id: f.started.paymentId },
        },
      ];
    },
  },
  {
    action: "payment.succeeded",
    run: async () => {
      const f = await pendingOnline("audit-succeeded");
      request.id = `evt_audit_${randomUUID()}`;
      await f.send(f.event("payment.succeeded", {}, request.id));
      return [
        {
          orgId: f.site.org.orgId,
          actor: null,
          entity: { type: "payment", id: f.started.paymentId },
        },
      ];
    },
  },
  {
    action: "payment.failed",
    run: async () => {
      const f = await pendingOnline("audit-failed");
      request.id = `evt_audit_${randomUUID()}`;
      await f.send(
        f.event("payment.failed", { amountPaise: null, reasonCode: "DECLINED" }, request.id),
      );
      return [
        {
          orgId: f.site.org.orgId,
          actor: null,
          entity: { type: "payment", id: f.started.paymentId },
        },
      ];
    },
  },
  {
    action: "payment.claimed",
    run: async () => {
      const f = await claimFixture("audit-claim");
      const doc = await uploadProof(f.site, f.resident.ctx, f.local);
      request.id = nextRequestId();
      const { paymentId } = await claim(f, doc);
      return [
        {
          orgId: f.site.org.orgId,
          actor: { userId: f.resident.userId, role: "resident" as Role },
          entity: { type: "payment", id: paymentId },
        },
      ];
    },
  },
  {
    action: "payment.proof_reviewed",
    run: async () => {
      const f = await claimFixture("audit-review");
      const doc = await uploadProof(f.site, f.resident.ctx, f.local);
      const { paymentId } = await claim(f, doc);
      request.id = nextRequestId();
      await reviewPaymentProof(
        f.site.accountant,
        { paymentId, decision: "reject", note: "Blurry" },
        billingDeps,
      );
      return [
        {
          orgId: f.site.org.orgId,
          actor: { userId: f.site.accountantId, role: "accountant" as Role },
          entity: { type: "payment", id: paymentId },
          reason: "Blurry",
        },
      ];
    },
  },
  {
    action: "provider_settlement.synced",
    run: async () => {
      const f = await pendingOnline("audit-sync");
      request.id = nextRequestId();
      await syncProviderSettlements(
        f.site.accountant,
        { from: "2026-12-05", to: "2026-12-07" },
        { ...billingDeps, provider: fakeProvider() },
      );
      return [
        {
          orgId: f.site.org.orgId,
          actor: { userId: f.site.accountantId, role: "accountant" as Role },
          entity: { type: "organization", id: f.site.org.orgId },
        },
      ];
    },
  },
  {
    action: "provider_settlement.matched",
    run: async () => {
      const f = await pendingOnline("audit-match");
      const provider = fakeProvider();
      provider.settlements = [
        {
          settlementRef: "s1",
          providerPaymentId: "pay_lost",
          grossPaise: 900_000,
          feePaise: 0,
          taxPaise: 0,
          netPaise: 900_000,
          settledOn: "2026-12-06",
          notesOrgId: f.site.org.orgId,
        },
      ];
      await syncProviderSettlements(
        f.site.accountant,
        { from: "2026-12-05", to: "2026-12-07" },
        { ...billingDeps, provider },
      );
      const settlementId = (
        await withTenant(
          f.site.org,
          (tx) => tx.execute<{ id: string }>(sql`select id from provider_settlements limit 1`),
          database,
        )
      ).rows[0]!.id;
      request.id = nextRequestId();
      await matchProviderSettlement(
        f.site.accountant,
        { settlementId, paymentId: f.started.paymentId },
        billingDeps,
      );
      return [
        {
          orgId: f.site.org.orgId,
          actor: { userId: f.site.accountantId, role: "accountant" as Role },
          entity: { type: "provider_settlement", id: settlementId },
        },
      ];
    },
  },
  {
    action: "payment.recorded",
    run: async () => {
      const site = await paySite("audit-pay", 1);
      const resident = await payResident(site, 0);
      await adhoc(site, resident.residentId, 500, "2026-12-31", "2026-12-07");
      request.id = nextRequestId();
      const paid = await pay(site, resident.residentId, 500, {}, "2026-12-07");
      return [
        {
          orgId: site.org.orgId,
          actor: { userId: site.accountantId, role: "accountant" as Role },
          entity: { type: "payment", id: paid.paymentId },
        },
      ];
    },
  },
  // communications part 2
  {
    action: "reminders.queued",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      await setSubscription(org, { status: "active", currentPeriodEnd: null });
      const ownerCtx = await ctxOf(org.ownerId, org.slug);
      const resident = await addResident({ ...org, ownerCtx }, { preferred: propertyId });
      await insertInvoice(org, {
        propertyId,
        residentId: resident.residentId,
        kind: "adhoc",
        dueDate: "2027-02-10",
      });
      const limits = {
        DUES_REMINDER_OFFSETS: [-3, 0, 3],
        DUES_REMINDER_HOUR_UTC: 4,
        DUES_REMINDER_CATCH_UP_DAYS: 2,
        DUES_REMINDER_CHUNK: 500,
        JOB_MAX_ATTEMPTS: 5,
        GRACE_DAYS: 7,
      };
      await runJobs({
        budgetMs: 30_000,
        orgId: org.orgId,
        clock: fakeClock("2027-02-10T04:00:00Z"),
        database,
        limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
        services: { limits, deliverMail: async () => ({ ok: true, providerMessageId: "m" }) },
      });
      const job = (
        await withTenant(
          org,
          (tx) =>
            tx.execute<{ id: string }>(
              sql`select id from jobs where type = 'communications.dues_reminders'`,
            ),
          database,
        )
      ).rows[0]!;
      request.id = job.id;
      // The system acts: no user, no role; the correlation id is the job's.
      return [{ orgId: org.orgId, actor: null, entity: { type: "job", id: job.id } }];
    },
  },
  {
    action: "announcement.scheduled",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { scheduledAnnouncementId } = await scheduleAnnouncement(
        owner,
        {
          propertyIds: [propertyId],
          roles: ["warden"],
          title: "Audit schedule",
          body: "Audit body",
          urgent: false,
          idempotencyKey: randomUUID(),
          publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        commsDeps,
      );
      return [ownerRow(org, "scheduled_announcement", scheduledAnnouncementId)];
    },
  },
  {
    action: "announcement.schedule_cancelled",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { scheduledAnnouncementId } = await scheduleAnnouncement(
        owner,
        {
          propertyIds: [propertyId],
          roles: ["warden"],
          title: "Audit cancel",
          body: "Audit body",
          urgent: false,
          idempotencyKey: randomUUID(),
          publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        commsDeps,
      );
      request.id = nextRequestId();
      await cancelScheduledAnnouncement(owner, { scheduledAnnouncementId }, commsDeps);
      return [ownerRow(org, "scheduled_announcement", scheduledAnnouncementId)];
    },
  },
  {
    action: "announcement.schedule_failed",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      // Nobody is in the audience (no warden besides the owner's role): the job refuses.
      const { scheduledAnnouncementId } = await scheduleAnnouncement(
        owner,
        {
          propertyIds: [propertyId],
          roles: ["resident"],
          title: "Audit failure",
          body: "Audit body",
          urgent: false,
          idempotencyKey: randomUUID(),
          publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        commsDeps,
      );
      await setSubscription(org, { status: "active", currentPeriodEnd: null });
      await runJobs({
        budgetMs: 30_000,
        orgId: org.orgId,
        clock: fakeClock(new Date(Date.now() + 2 * 86_400_000)),
        database,
        limits: { JOB_BATCH_SECONDS: 40, JOB_KICK_SECONDS: 10 },
        services: {
          limits: { GRACE_DAYS: 7, JOB_MAX_ATTEMPTS: 5, ANNOUNCEMENT_MAX_RECIPIENTS: 100 },
        },
        ensureDaily: false,
      });
      const job = (
        await withTenant(
          org,
          (tx) =>
            tx.execute<{ id: string }>(
              sql`select id from jobs where type = 'communications.publish_scheduled'`,
            ),
          database,
        )
      ).rows[0]!;
      request.id = job.id;
      return [
        {
          orgId: org.orgId,
          actor: null,
          entity: { type: "scheduled_announcement", id: scheduledAnnouncementId },
        },
      ];
    },
  },
  {
    action: "reminders.emails_retried",
    run: async () => {
      const { org } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      await retryReminderEmails(owner, {}, commsDeps);
      return [ownerRow(org, "organization", org.orgId)];
    },
  },
  // dashboard-and-reports
  {
    action: "expense.recorded",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { expenseId } = await recordExpense(owner, expenseInput(propertyId), reportSweepDeps());
      return [ownerRow(org, "expense", expenseId)];
    },
  },
  {
    action: "expense.voided",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { expenseId } = await recordExpense(owner, expenseInput(propertyId), reportSweepDeps());
      request.id = nextRequestId();
      await voidExpense(owner, { expenseId, reason: "Entered twice" }, reportSweepDeps());
      return [{ ...ownerRow(org, "expense", expenseId), reason: "Entered twice" }];
    },
  },
  {
    action: "expense.receipt_attached",
    run: async () => {
      const { org, propertyId } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const deps = reportSweepDeps();
      const { expenseId } = await recordExpense(owner, expenseInput(propertyId), deps);
      const upload = await requestExpenseReceiptUpload(
        owner,
        { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: SWEEP_PNG.length },
        deps,
      );
      await storage.acceptUpload(upload.upload.fields.token!, "image/png", SWEEP_PNG);
      request.id = nextRequestId();
      await confirmExpenseReceiptUpload(owner, { documentId: upload.documentId }, deps);
      return [ownerRow(org, "expense", expenseId)];
    },
  },
  {
    action: "report_export.requested",
    run: async () => {
      const { org } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const { exportId } = await requestExport(
        owner,
        { report: "occupancy", format: "csv", filters: {}, idempotencyKey: randomUUID() },
        reportSweepDeps(),
      );
      return [ownerRow(org, "report_export", exportId)];
    },
  },
  {
    action: "report_export.downloaded",
    run: async () => {
      const { org } = await propertyOf();
      const owner = await ctxOf(org.ownerId, org.slug);
      const deps = reportSweepDeps();
      const { exportId } = await requestExport(
        owner,
        { report: "occupancy", format: "csv", filters: {}, idempotencyKey: randomUUID() },
        deps,
      );
      request.id = nextRequestId();
      await authorizeExportDownload(owner, exportId, deps);
      return [ownerRow(org, "report_export", exportId)];
    },
  },
  // checkout-and-settlement
  {
    action: "notice.submitted",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      await checkIn(
        f.owner,
        {
          stayId,
          rulesAck: true,
          keysIssued: true,
          arrivalDate: "2026-01-01",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      request.id = nextRequestId();
      const { noticeId } = await submitNotice(
        f.owner,
        { stayId, reason: "Told me at the desk", idempotencyKey: `audit-${run}-${next()}` },
        allocationDeps,
      );
      return [{ ...ownerRow(f.org, "notice", noticeId), reason: "Told me at the desk" }];
    },
  },
  {
    action: "notice.withdrawn",
    run: async () => {
      const f = await allocationFixture();
      const { stayId } = await assignBed(f.owner, assignInput(f), allocationDeps);
      await checkIn(
        f.owner,
        {
          stayId,
          rulesAck: true,
          keysIssued: true,
          arrivalDate: "2026-01-01",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      const { noticeId } = await submitNotice(
        f.owner,
        { stayId, reason: "Told me at the desk", idempotencyKey: `audit-${run}-${next()}` },
        allocationDeps,
      );
      request.id = nextRequestId();
      await withdrawNotice(f.owner, { noticeId, reason: "Plans changed" }, allocationDeps);
      return [{ ...ownerRow(f.org, "notice", noticeId), reason: "Plans changed" }];
    },
  },
  {
    action: "stay.exited",
    run: async () => {
      const f = await allocationFixture();
      // No rent and no deposit, so the exit's billing writes no audit row of its own.
      const { stayId } = await assignBed(
        f.owner,
        { ...assignInput(f), monthlyRatePaise: 0, depositPaise: 0 },
        allocationDeps,
      );
      await checkIn(
        f.owner,
        {
          stayId,
          rulesAck: true,
          keysIssued: true,
          arrivalDate: "2026-01-01",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      await submitNotice(
        f.owner,
        { stayId, reason: "Told me at the desk", idempotencyKey: `audit-${run}-${next()}` },
        allocationDeps,
      );
      request.id = nextRequestId();
      await confirmExit(
        f.owner,
        {
          stayId,
          note: "Keys at the desk",
          keysReturned: true,
          idempotencyKey: `audit-${run}-${next()}`,
        },
        allocationDeps,
      );
      return [{ ...ownerRow(f.org, "stay", stayId), reason: "Keys at the desk" }];
    },
  },
  {
    action: "settlement.prepared",
    run: async () => {
      const f = await exitedFixture();
      request.id = nextRequestId();
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      return [ownerRow(f.org, "settlement", settlementId)];
    },
  },
  {
    action: "settlement.evidence_added",
    run: async () => {
      const f = await exitedFixture();
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
      const asked = await requestSettlementEvidenceUpload(
        f.owner,
        { settlementId, fileName: "a.png", contentType: "image/png", sizeBytes: bytes.length },
        settleDeps,
      );
      await storage.acceptUpload(asked.upload.fields.token!, "image/png", bytes);
      request.id = nextRequestId();
      await confirmSettlementEvidenceUpload(f.owner, { documentId: asked.documentId }, settleDeps);
      return [ownerRow(f.org, "settlement", settlementId)];
    },
  },
  {
    action: "settlement.submitted",
    run: async () => {
      const f = await exitedFixture();
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      request.id = nextRequestId();
      await submitSettlement(f.owner, { settlementId }, allocationDeps);
      return [ownerRow(f.org, "settlement", settlementId)];
    },
  },
  {
    action: "settlement.disputed",
    run: async () => {
      const f = await exitedFixture({ portal: true });
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      await submitSettlement(f.owner, { settlementId }, allocationDeps);
      const resident = f.portal!;
      request.id = nextRequestId();
      await disputeSettlement(resident.ctx, { settlementId, reason: "Not mine" }, allocationDeps);
      return [
        {
          orgId: f.org.orgId,
          actor: { userId: resident.userId, role: "resident" },
          entity: { type: "settlement", id: settlementId },
          reason: "Not mine",
        },
      ];
    },
  },
  {
    action: "settlement.returned",
    run: async () => {
      const f = await exitedFixture();
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      await submitSettlement(f.owner, { settlementId }, allocationDeps);
      request.id = nextRequestId();
      await returnSettlement(f.owner, { settlementId, reason: "Check again" }, allocationDeps);
      return [{ ...ownerRow(f.org, "settlement", settlementId), reason: "Check again" }];
    },
  },
  {
    action: "settlement.approved",
    run: async () => {
      const f = await exitedFixture();
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      await submitSettlement(f.owner, { settlementId }, allocationDeps);
      request.id = nextRequestId();
      await approveSettlement(f.owner, { settlementId, expectedRefundablePaise: 0 }, settleDeps);
      return [ownerRow(f.org, "settlement", settlementId)];
    },
  },
  {
    action: "refund.recorded",
    run: async () => {
      const f = await exitedFixture({ depositPaise: 100_000 });
      const { settlementId } = await prepareSettlement(
        f.owner,
        settlementInput(f.stayId),
        allocationDeps,
      );
      await submitSettlement(f.owner, { settlementId }, allocationDeps);
      await approveSettlement(
        f.owner,
        { settlementId, expectedRefundablePaise: 100_000 },
        settleDeps,
      );
      request.id = nextRequestId();
      const { refundId } = await recordRefund(
        f.owner,
        {
          settlementId,
          amountPaise: 100_000,
          method: "cash",
          paidOn: "2026-01-02",
          idempotencyKey: `audit-${run}-${next()}`,
        },
        { database, clock: fakeClock("2026-01-02T05:00:00Z") },
      );
      return [ownerRow(f.org, "refund", refundId)];
    },
  },
  // bulk-import
  {
    action: "import_batch.created",
    run: async () => {
      const { org, propertyId, deps } = await importSite("created");
      request.id = nextRequestId();
      const { batchId } = await requestImportUpload(
        org.ownerCtx,
        { kind: "residents", propertyId, fileName: "a.csv", contentType: "text/csv", sizeBytes: 5 },
        deps,
      );
      return [ownerRow(org, "import_batch", batchId)];
    },
  },
  {
    action: "import_batch.mapped",
    run: async () => {
      const { org, propertyId, deps } = await importSite("mapped");
      const up = await importUpload(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [
          ["Map Person", String(9_400_000_000 + next()), "", "", ""],
        ]),
      });
      await importWork(org.orgId, up.jobId, deps);
      request.id = nextRequestId();
      await setImportMapping(
        org.ownerCtx,
        { batchId: up.batchId, mapping: { "Full name": "fullName", Phone: "phone" } },
        deps,
      );
      return [ownerRow(org, "import_batch", up.batchId)];
    },
  },
  {
    action: "import_batch.reviewed",
    run: async () => {
      const { org, propertyId, deps } = await importSite("reviewed");
      const phone = String(9_400_000_000 + next());
      const batchId = await validatedBatch(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [
          ["Review One", phone, "", "", ""],
          ["Review Two", phone, "", "", ""],
        ]),
      });
      request.id = nextRequestId();
      await setRowResolutions(org.ownerCtx, { batchId, all: "create" }, deps);
      return [ownerRow(org, "import_batch", batchId)];
    },
  },
  {
    action: "import_batch.cancelled",
    run: async () => {
      const { org, propertyId, deps } = await importSite("cancelled");
      const up = await importUpload(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [
          ["Cancel Person", String(9_400_000_000 + next()), "", "", ""],
        ]),
      });
      request.id = nextRequestId();
      await cancelImport(org.ownerCtx, { batchId: up.batchId }, deps);
      return [ownerRow(org, "import_batch", up.batchId)];
    },
  },
  {
    action: "import_batch.commit_started",
    run: async () => {
      const { org, propertyId, deps } = await importSite("commit-started");
      const batchId = await validatedBatch(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [
          ["Start Person", String(9_400_000_000 + next()), "", "", ""],
        ]),
      });
      request.id = nextRequestId();
      await commitImport(org.ownerCtx, { batchId }, deps);
      return [ownerRow(org, "import_batch", batchId)];
    },
  },
  {
    action: "import_batch.committed",
    run: async () => {
      const { org, propertyId, deps } = await importSite("committed");
      const batchId = await validatedBatch(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [["Done Person", "123", "", "", ""]]),
      });
      const started = await commitImport(org.ownerCtx, { batchId }, deps);
      request.id = nextRequestId();
      await importWork(org.orgId, started.jobId, deps);
      return [ownerRow(org, "import_batch", batchId)];
    },
  },
  {
    action: "import_batch.failed",
    run: async () => {
      const { org, propertyId, deps } = await importSite("failed");
      const batchId = await validatedBatch(org.ownerCtx, deps, {
        kind: "residents",
        propertyId,
        bytes: importCsv(RESIDENT_HEADER, [
          ["Fail Person", String(9_400_000_000 + next()), "", "", ""],
        ]),
      });
      const started = await commitImport(org.ownerCtx, { batchId }, deps);
      await setSubscription(org, { status: "read_only" });
      request.id = nextRequestId();
      await importWork(org.orgId, started.jobId, deps);
      return [ownerRow(org, "import_batch", batchId)];
    },
  },
];

/** An organisation with a property for the import audit cases; the request id is the caller's. */
async function importSite(label: string) {
  const org = await newBigOrg(`audit-imp-${label}`);
  const { propertyId } = await newProperty(org, `AI${next()}`, 2);
  return { org, propertyId, deps: await makeImportDeps() };
}

// billing
/** An organisation with one resident invoiced for January 2027 and an accountant. */
async function invoicedSite(label: string) {
  const site = await billingSite(label, { beds: 2 });
  const stay = await placeStay(site.org, {
    propertyId: site.propertyId,
    bedId: site.bedIds[0]!,
    from: "2027-01-01",
  });
  await runCycle(site.org, site.org.ownerCtx, site.propertyId, "2027-01-01", clockOn("2027-01-01"));
  const accountant = await newStaff(site.org, "accountant", "all");
  const invoice = (await invoicesOf(site.org, stay.residentId))[0]!;
  return { site, accountant, invoice };
}

/**
 * An organisation whose owner has requested an export (`failing`: its storage refuses the
 * bytes). The request id is the one the later transactions ran under: see `exportDeps`.
 */
async function exportOf(options: { failing?: boolean } = {}) {
  const org = await auditOrg();
  const owner = await ctxOf(org.ownerId, org.slug);
  const deps = options.failing
    ? {
        ...exportDeps,
        storage: {
          ...exportDeps.storage,
          writeObject: async (key: string, contentType: string) => {
            const writer = await exportDeps.storage.writeObject(key, contentType);
            return {
              ...writer,
              write: async () => {
                throw new Error("disk full");
              },
            };
          },
        },
      }
    : exportDeps;
  const { exportId, status } = await requestOrgExport(owner, deps);
  return { org, owner, exportId, status };
}

/** Organisations for the audit cases (one each, so rows can't mix). */
async function auditOrg(): Promise<Org> {
  const org = await newOrg("audit");
  request.id = nextRequestId();
  return org;
}

async function pendingInvitation(org: Org): Promise<string> {
  const owner = await ctxOf(org.ownerId, org.slug);
  const { invitationId } = await inviteStaff(
    owner,
    { email: freshEmail("pending"), role: "warden" },
    invitationDeps,
  );
  request.id = nextRequestId();
  return invitationId;
}

/** An organisation with one property, and a fresh request id for the mutation under test. */
async function propertyOf(): Promise<{ org: Org; propertyId: string }> {
  const org = await auditOrg();
  const { propertyId } = await createProperty(
    await ctxOf(org.ownerId, org.slug),
    PROPERTY,
    inventoryDeps,
  );
  request.id = nextRequestId();
  return { org, propertyId };
}

// feature 8 (maintenance)
/** An organisation with a property, an open ticket and a warden, and a fresh request id. */
async function ticketOf() {
  const { org, propertyId } = await propertyOf();
  const owner = await ctxOf(org.ownerId, org.slug);
  const wardenUser = await newPerson("audit-warden");
  const warden = await addMembership(org.orgId, wardenUser, "warden");
  const { ticketId } = await createTicket(
    owner,
    { ...TICKET, propertyId, idempotencyKey: randomUUID() },
    maintenanceDeps,
  );
  request.id = nextRequestId();
  return { org, propertyId, ticketId, owner, warden };
}

function ownerRow(org: Org, type: string, id: string): Expected {
  return { orgId: org.orgId, actor: { userId: org.ownerId, role: "owner" }, entity: { type, id } };
}

/**
 * A user-level event (MFA, an ended session) for an owner of one organisation who is also a
 * warden in another: one row in each, in the highest role held there.
 */
async function userLevel(action: "mfa.enabled" | "mfa.disabled" | "session.ended") {
  const home = await newOrg("user-home");
  const other = await newOrg("user-other");
  await addMembership(other.orgId, home.ownerId, "warden");
  const sessionId = await newSession(home.ownerId);
  request.id = nextRequestId();
  let entity: Expected["entity"];
  if (action === "session.ended") {
    await endSession(home.ownerId, sessionId, { database, logger: silent });
    entity = { type: "session", id: sessionId };
    const [left] = await database
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.id, sessionId));
    expect(left).toBeUndefined();
  } else {
    await recordMfaChange(database, home.ownerId, action, silent);
    entity = { type: "user", id: home.ownerId };
  }
  return [
    { orgId: home.orgId, actor: { userId: home.ownerId, role: "owner" as Role }, entity },
    { orgId: other.orgId, actor: { userId: home.ownerId, role: "warden" as Role }, entity },
  ];
}

/** An organisation with one open case, and a fresh request id for the mutation under test. */
async function caseOf() {
  const org = await auditOrg();
  const owner = await ctxOf(org.ownerId, org.slug);
  const { caseId } = await openCase(owner, { subject: "Sweep", message: "Body" }, supportDeps);
  request.id = nextRequestId();
  return { org, caseId, owner };
}

/** An organisation with one active support access grant, and a fresh request id. */
async function grantOf() {
  const org = await auditOrg();
  const owner = await ctxOf(org.ownerId, org.slug);
  const operator = await sweepOperator("grant");
  const { grantId } = await grantSupportAccess(
    owner,
    { email: operator.email, hours: 1, reason: "Sweep" },
    supportAccessDeps,
  );
  request.id = nextRequestId();
  return { org, grantId, owner, operator };
}

/** A platform operator's change to an organisation's subscription: one row, in that organisation. */
async function platformChange(
  action:
    | "subscription.plan_changed"
    | "subscription.trial_extended"
    | "subscription.renewed"
    | "subscription.status_set",
) {
  const org = await auditOrg();
  const operator = {
    userId: `platform-sweep-${run}`,
    sessionId: "s",
    name: "Operator",
    email: "operator@platform.example",
    roles: ["platform_admin" as const],
  };
  const platformDeps = { database, limits: { GRACE_DAYS: 7, PAGE_SIZE: 20, MAX_PAGE_SIZE: 100 } };
  const [subscription] = await withTenant(
    { orgId: org.orgId },
    (tx) =>
      tx
        .select({ id: schema.subscriptions.id })
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.orgId, org.orgId)),
    database,
  );
  let reason: string | undefined;
  if (action === "subscription.plan_changed") {
    await changePlan(operator, { orgId: org.orgId, planCode: "business" }, platformDeps);
  } else if (action === "subscription.trial_extended") {
    await extendTrial(operator, { orgId: org.orgId, days: 5 }, platformDeps);
  } else if (action === "subscription.renewed") {
    await recordRenewal(
      operator,
      { orgId: org.orgId, periodEnd: new Date(Date.now() + 30 * 86_400_000) },
      platformDeps,
    );
  } else {
    reason = "Manual correction";
    await setSubscriptionStatus(
      operator,
      { orgId: org.orgId, status: "read_only", reason },
      platformDeps,
    );
  }
  return [
    {
      orgId: org.orgId,
      actor: { userId: operator.userId, role: "platform_admin" as unknown as Role },
      entity: { type: "subscription", id: subscription!.id },
      ...(reason ? { reason } : {}),
    },
  ];
}

// feature 4 (allocation)
const allocationDeps = { database };
/** Settlement services that read limits from the env module are given them (no env in this file). */
const settleDeps = {
  database,
  storage,
  limits: { APPROVAL_THRESHOLD_PAISE: 2_500_000, MAX_UPLOAD_BYTES: 5_242_880 },
};

/** An organisation with a property of two ready beds and a resident; a fresh request id. */
async function allocationFixture() {
  const org = await auditOrg();
  const owner = await ctxOf(org.ownerId, org.slug);
  const { propertyId } = await createProperty(owner, PROPERTY, inventoryDeps);
  const { roomTypeId } = await upsertRoomType(
    owner,
    { propertyId, name: "Dorm", capacity: 2 },
    inventoryDeps,
  );
  const { bedIds } = await createRoom(
    owner,
    { propertyId, number: "A1", roomTypeId },
    inventoryDeps,
  );
  const { residentId } = await createResident(
    owner,
    { fullName: "Audit Stay", phone: `9${String(next()).padStart(9, "6")}` },
    residentDeps,
  );
  request.id = nextRequestId();
  return { org, owner, propertyId, bedIds, residentId };
}

/** A valid `assignBed` input for the fixture's first bed and resident. */
function assignInput(f: Awaited<ReturnType<typeof allocationFixture>>) {
  return {
    residentId: f.residentId,
    bedId: f.bedIds[0]!,
    startDate: "2099-01-01",
    monthlyRatePaise: 900_000,
    depositPaise: 1_800_000,
    billingCycle: "monthly" as const,
    idempotencyKey: `audit-${run}-${next()}`,
  };
}

/** An expected arrival in org B (its first resident on its bed), made once: the sweep's target. */
let foreignStayId: string | undefined;
async function foreignStayOf(b: World["b"]): Promise<string> {
  if (foreignStayId) return foreignStayId;
  const owner = await ctxOf(b.ownerId, b.slug);
  const { stayId } = await assignBed(
    owner,
    {
      residentId: b.residentId,
      bedId: b.bedId,
      startDate: "2099-01-01",
      monthlyRatePaise: 1000,
      depositPaise: 1000,
      billingCycle: "monthly",
      idempotencyKey: `sweep-${run}-foreign`,
    },
    allocationDeps,
  );
  foreignStayId = stayId;
  return stayId;
}
// --- end feature 4 (allocation) ---

/** A stay checked in on 2026-01-01 with a notice, exited on 2026-01-02, no rent; the deposit (if any) planted in the ledger as held. */
async function exitedFixture(options: { depositPaise?: number; portal?: boolean } = {}) {
  const base = await allocationFixture();
  const portal = options.portal ? await acceptedResident(base.org, base.owner) : null;
  const f = { ...base, residentId: portal?.residentId ?? base.residentId };
  const { stayId } = await assignBed(
    f.owner,
    { ...assignInput(f), monthlyRatePaise: 0, depositPaise: 0 },
    allocationDeps,
  );
  await checkIn(
    f.owner,
    {
      stayId,
      rulesAck: true,
      keysIssued: true,
      arrivalDate: "2026-01-01",
      idempotencyKey: `audit-${run}-${next()}`,
    },
    allocationDeps,
  );
  await submitNotice(
    f.owner,
    { stayId, reason: "Told me at the desk", idempotencyKey: `audit-${run}-${next()}` },
    allocationDeps,
  );
  if (options.depositPaise) {
    // A deposit paid in: receivable +D / deposit_liability -D, then cash_clearing +D / receivable -D.
    await withTenant(
      { orgId: f.org.orgId },
      async (tx) => {
        for (const entries of [
          [
            { account: "receivable" as const, amountPaise: options.depositPaise! },
            { account: "deposit_liability" as const, amountPaise: -options.depositPaise! },
          ],
          [
            { account: "cash_clearing" as const, amountPaise: options.depositPaise! },
            { account: "receivable" as const, amountPaise: -options.depositPaise! },
          ],
        ]) {
          await postTransaction(tx, {
            orgId: f.org.orgId,
            residentId: f.residentId,
            type: "adjustment",
            source: { type: "audit", id: randomUUID() },
            createdBy: null,
            entries,
          });
        }
      },
      database,
    );
  }
  await confirmExit(
    f.owner,
    {
      stayId,
      exitDate: "2026-01-02",
      keysReturned: true,
      idempotencyKey: `audit-${run}-${next()}`,
    },
    { database, clock: fakeClock("2026-01-02T05:00:00Z") },
  );
  request.id = nextRequestId();
  return { ...f, stayId, portal };
}

function settlementInput(stayId: string) {
  return {
    stayId,
    inspection: { items: [{ area: "Bed", condition: "ok" as const }] },
    deductions: [],
  };
}

const nextRequestId = () => `req-sweep-${run}-${next()}`;

describe("audit coverage (AC20)", () => {
  // AC20: the cases cover the spec's Audit list, which is the catalogue minus the demo reset.
  it("has a case for every audited action of this feature", () => {
    const catalogued = Object.keys(AUDIT_ACTIONS).filter((a) => a !== "demo.seeded");
    expect(AUDIT_CASES.map((c) => c.action).sort()).toEqual(catalogued.sort());
  });

  // AC20: exactly one row per organisation, every field present, under the request's id.
  it.each(AUDIT_CASES.map((c) => [c.action, c] as const))(
    "%s writes exactly one complete audit row",
    async (action, c) => {
      request.id = nextRequestId();
      const expected = await c.run();
      const requestId = request.id;
      for (const want of expected) {
        const rows = await rowsOfRequest(want.orgId, requestId);
        expect(rows).toEqual([
          {
            org_id: want.orgId,
            actor_user_id: want.actor?.userId ?? null,
            actor_role: want.actor?.role ?? null,
            action,
            entity_type: want.entity.type,
            entity_id: want.entity.id,
            reason: want.reason ?? null,
            request_id: requestId,
          },
        ]);
      }
    },
    // The demo reset seeds a whole organisation: slow while every file runs at once.
    60_000,
  );

  // AC20: no audit row written by these mutations holds a credential: password hashes, session
  // tokens, invitation tokens or their hashes, TOTP secrets or backup codes, verification values
  // (the credentials of the whole database are the haystack). Only this file's organisations
  // are scanned: other files plant raw rows on purpose (activity.test.ts checks redaction on
  // read).
  it("no audit row contains a password, code, token or TOTP secret", async () => {
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      const secrets = (
        await admin.query<{ value: string }>(
          `select password as value from account where password is not null
           union all select token from session
           union all select token_hash from invitations
           union all select secret from two_factor
           union all select backup_codes from two_factor
           union all select value from verification`,
        )
      ).rows
        .map((row) => row.value)
        // Short values (a 6-digit code) could match any id by chance; they are covered by the
        // key-name check below. Long ones are matched anywhere in the row.
        .filter((value) => value.length >= 16);
      for (const mail of sent) secrets.push(decodeURIComponent(mail.link.split("/").pop()!));
      secrets.push(PASSWORD);
      expect(secrets.length).toBeGreaterThan(10);

      const rows = (
        await admin.query<{ id: string; text: string }>(
          `select id::text, row_to_json(audit_log)::text as text from audit_log
            where org_id = any($1::uuid[])`,
          [createdOrgs],
        )
      ).rows;
      expect(rows.length).toBeGreaterThan(0);
      const leaks = rows.filter((row) => secrets.some((secret) => row.text.includes(secret)));
      expect(leaks).toEqual([]);

      // Snapshot keys (at any depth) that name a credential hold only the redaction marker.
      const snapshots = (
        await admin.query<{ before: unknown; after: unknown }>(
          `select before, after from audit_log
            where org_id = any($1::uuid[]) and (before is not null or after is not null)`,
          [createdOrgs],
        )
      ).rows;
      const credentialKey = /password|token|secret|otp|backup/i;
      const exposed: string[] = [];
      const walk = (value: unknown, path: string) => {
        if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}[${i}]`));
        else if (value && typeof value === "object") {
          for (const [key, item] of Object.entries(value)) {
            if (credentialKey.test(key) && item !== "[redacted]") exposed.push(`${path}.${key}`);
            else walk(item, `${path}.${key}`);
          }
        }
      };
      snapshots.forEach((row, i) => walk({ before: row.before, after: row.after }, `row${i}`));
      expect(exposed).toEqual([]);
    } finally {
      await admin.end();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// TD21: two concurrent invitations of one person for one role leave one pending invitation
// ---------------------------------------------------------------------------------------------

describe("concurrent duplicate invitation (TD21)", () => {
  it("leaves one pending invitation; the second call re-sends it", async () => {
    const org = await newOrg("race");
    const owner = await ctxOf(org.ownerId, org.slug);
    const email = freshEmail("raced");
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        inviteStaff(owner, { email, role: "warden" }, invitationDeps),
      ),
    );
    expect(new Set(results.map((r) => r.invitationId)).size).toBe(1);
    const pending = await withTenant(
      { orgId: org.orgId },
      (tx) =>
        tx
          .select({ id: schema.invitations.id })
          .from(schema.invitations)
          .where(and(eq(schema.invitations.orgId, org.orgId), eq(schema.invitations.email, email))),
      database,
    );
    expect(pending).toHaveLength(1);
  });
});
