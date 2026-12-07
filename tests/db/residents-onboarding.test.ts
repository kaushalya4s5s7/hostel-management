import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { fakeClock } from "@/server/adapters/clock";
import { createLocalStorage } from "@/server/files/local";
import { createAuth } from "@/server/identity/auth";
import { resolvePortalCtx, type Ctx } from "@/server/identity/ctx";
import { acceptInvitation, listStaff } from "@/server/identity/invitations";
import { createLogger } from "@/server/logger";
import { confirmUpload, requestUpload } from "@/server/residents/documents";
import { inviteResident, type ResidentInvitationMail } from "@/server/residents/invite";
import {
  getOwnResident,
  ownResidentId,
  saveOnboardingStep,
  updateOwnProfile,
} from "@/server/residents/onboarding";
import { createResident, listResidents } from "@/server/residents/residents";
import { setVerificationStatus } from "@/server/residents/verification";
import {
  codeOf,
  database,
  fieldErrorsOf,
  newOrg,
  newStaff,
  pool,
  run,
  type Org,
} from "../support/inventory";

/**
 * Resident invitation and self-onboarding against the real database (residents-04): AC7
 * (acceptance twice, concurrently or after a refresh gives one account, one resident
 * membership and the same resident; a re-send kills the old link; an expired link) and AC8
 * (resume at the first unfinished step in a new session, submit, never another resident's
 * record).
 */
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": "req-onboarding" }),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));
afterAll(() => pool.end());

const auth = createAuth({
  database,
  config: {
    BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-onboarding",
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
  },
  sendCode: async () => {},
  logger: createLogger({ level: "silent" }),
});

const clock = fakeClock("2026-12-07T10:00:00Z");
const sent: ResidentInvitationMail[] = [];
const limits = {
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  MAX_UPLOAD_BYTES: 5_242_880,
  INVITATION_VALID_DAYS: 7,
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
};
let storage: ReturnType<typeof createLocalStorage>;
let deps: {
  database: typeof database;
  clock: typeof clock;
  storage: typeof storage;
  limits: typeof limits;
  deliver: (mail: ResidentInvitationMail) => Promise<boolean>;
};
const acceptLimits = {
  INVITATION_VALID_DAYS: 7,
  INVITE_ACCEPT_MAX_ATTEMPTS: 1000,
  INVITE_ACCEPT_WINDOW_MINUTES: 15,
  PRIVILEGED_SESSION_HOURS: 12,
};
const PASSWORD = "blue mango rides daily";
let counter = 0;

beforeAll(async () => {
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-onb-")),
    secret: "test-only-secret-0123456789abcdef-onboarding",
  });
  deps = {
    database,
    clock,
    storage,
    limits,
    deliver: async (mail) => {
      sent.push(mail);
      return true;
    },
  };
});

const staffCtx = (org: Org) => ({ ...org.ownerCtx, orgName: "Test PG", isDemo: false });
const tokenFor = (to: string) => {
  const mail = sent.findLast((m) => m.to === to);
  if (!mail) throw new Error(`no mail to ${to}`);
  return decodeURIComponent(new URL(mail.link).pathname.split("/").pop()!);
};
const accept = (
  token: string,
  who: { userId: string | null } = { userId: null },
  override: Partial<{ clock: typeof clock }> = {},
) =>
  acceptInvitation(
    { token, name: "Resident Person", password: PASSWORD },
    { userId: who.userId, client: `198.51.100.${++counter}` },
    { database, clock, auth, limits: acceptLimits, ...override },
  );

async function newResident(org: Org, label: string) {
  const email = `${label}-${run}-${++counter}@onboarding.example`;
  const { residentId } = await createResident(
    org.ownerCtx,
    { fullName: `Res ${label}`, phone: `9${String(counter).padStart(9, "0")}`, email },
    deps,
  );
  return { residentId, email };
}

async function portalCtx(userId: string): Promise<Ctx> {
  const result = await resolvePortalCtx(database, {
    sessionId: `s-${userId}`,
    userId,
    name: userId,
    email: "x@y.example",
    emailVerified: true,
    twoFactorEnabled: false,
    activeMembershipId: null,
  });
  if (result.status !== "ok") throw new Error("no portal ctx");
  return result.ctx;
}

async function counts(orgId: string, email: string) {
  const users = await database
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email));
  const members = await withTenant(
    { orgId },
    (tx) =>
      tx
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.role, "resident"))),
    database,
  );
  return { users: users.map((u) => u.id), residentMemberships: members.length };
}

describe("resident invitation and acceptance (AC7)", () => {
  let org: Org;
  beforeAll(async () => {
    org = await newOrg("onb7");
  });

  it("refuses to invite a resident without an email (NO_CONTACT)", async () => {
    const { residentId } = await createResident(
      org.ownerCtx,
      { fullName: "No Mail", phone: "9000000100" },
      deps,
    );
    expect(await codeOf(inviteResident(staffCtx(org), { residentId }, deps))).toBe("NO_CONTACT");
  });

  it("is staff-only: a resident-role member can't invite", async () => {
    const warden = await newStaff(org, "accountant");
    const { residentId } = await newResident(org, "perm");
    expect(
      await codeOf(
        inviteResident({ ...warden.ctx, orgName: "x", isDemo: false }, { residentId }, deps),
      ),
    ).toBe("FORBIDDEN");
  });

  it("accepts once: one account, one resident membership, linked to the same resident", async () => {
    const { residentId, email } = await newResident(org, "once");
    expect(await inviteResident(staffCtx(org), { residentId }, deps)).toMatchObject({
      mailed: true,
      resent: false,
    });
    const token = tokenFor(email);
    const before = (await counts(org.orgId, email)).residentMemberships;
    const first = await accept(token);
    expect(first).toMatchObject({ newAccount: true, portal: true });
    // After a refresh (or a second click) the link is used up: nothing is created again.
    expect(await codeOf(accept(token))).toBe("INVITE_USED");
    const { users, residentMemberships } = await counts(org.orgId, email);
    expect(users).toHaveLength(1);
    expect(residentMemberships).toBe(before + 1);
    const [row] = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx
          .select({ userId: schema.residents.userId, status: schema.residents.onboardingStatus })
          .from(schema.residents)
          .where(eq(schema.residents.id, residentId)),
      database,
    );
    expect(row).toEqual({ userId: users[0], status: "invited" });
    // A resident who has portal access can't be invited again.
    expect(await codeOf(inviteResident(staffCtx(org), { residentId }, deps))).toBe(
      "ALREADY_MEMBER",
    );
  });

  it("concurrent acceptances create exactly one account and one membership", async () => {
    const { residentId, email } = await newResident(org, "race");
    await inviteResident(staffCtx(org), { residentId }, deps);
    const token = tokenFor(email);
    const before = (await counts(org.orgId, email)).residentMemberships;
    const results = await Promise.allSettled([accept(token), accept(token), accept(token)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const { users, residentMemberships } = await counts(org.orgId, email);
    expect(users).toHaveLength(1);
    expect(residentMemberships).toBe(before + 1);
    const [row] = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx
          .select({ userId: schema.residents.userId })
          .from(schema.residents)
          .where(eq(schema.residents.id, residentId)),
      database,
    );
    expect(row!.userId).toBe(users[0]);
  });

  it("a re-sent invitation replaces the link: the old one stops working", async () => {
    const { residentId, email } = await newResident(org, "resend");
    await inviteResident(staffCtx(org), { residentId }, deps);
    const oldToken = tokenFor(email);
    expect(await inviteResident(staffCtx(org), { residentId }, deps)).toMatchObject({
      resent: true,
    });
    const newToken = tokenFor(email);
    expect(newToken).not.toBe(oldToken);
    expect(await codeOf(accept(oldToken))).toBe("INVITE_INVALID");
    expect(await codeOf(accept(newToken))).toBe("ok");
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from invitations where resident_id = ${residentId}`,
        ),
      database,
    );
    // One invitation row, re-issued, never a second one.
    expect(rows[0]!.n).toBe(1);
  });

  it("an expired link is INVITE_EXPIRED", async () => {
    const { residentId, email } = await newResident(org, "expired");
    await inviteResident(staffCtx(org), { residentId }, deps);
    const later = fakeClock("2026-12-20T10:00:00Z");
    expect(await codeOf(accept(tokenFor(email), { userId: null }, { clock: later }))).toBe(
      "INVITE_EXPIRED",
    );
  });

  it("two pending invitations can't share an email; a resident invitation isn't on the Staff page", async () => {
    const { residentId, email } = await newResident(org, "shared");
    await inviteResident(staffCtx(org), { residentId }, deps);
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ id: string }>(
          sql`insert into residents (org_id, full_name, name_normalized, phone_e164, email)
              values (${org.orgId}, 'Twin', 'twin', '+919000000555', ${email}) returning id`,
        ),
      database,
    );
    expect(await codeOf(inviteResident(staffCtx(org), { residentId: rows[0]!.id }, deps))).toBe(
      "CONFLICT",
    );
    const staff = await listStaff(staffCtx(org), {
      database,
      clock,
      limits: { ...acceptLimits, MAX_PAGE_SIZE: 100 },
    });
    expect(staff.invitations.map((i) => i.role)).not.toContain("resident");
  });
});

describe("self-onboarding (AC8)", () => {
  let org: Org;
  let residentId: string;
  let userId: string;
  let otherResidentId: string;
  beforeAll(async () => {
    org = await newOrg("onb8");
    const mine = await newResident(org, "mine");
    residentId = mine.residentId;
    await inviteResident(staffCtx(org), { residentId }, deps);
    await accept(tokenFor(mine.email));
    userId = (await counts(org.orgId, mine.email)).users[0]!;
    otherResidentId = (await newResident(org, "other")).residentId;
  });

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  async function upload(ctx: Ctx, kind: "id_proof" | "agreement") {
    const ticket = await requestUpload(
      ctx,
      { residentId, kind, fileName: "f.png", contentType: "image/png", sizeBytes: png.length },
      deps,
    );
    await storage.acceptUpload(ticket.upload.fields.token!, "image/png", png);
    await confirmUpload(ctx, { documentId: ticket.documentId }, deps);
  }

  it("resumes at the first unfinished step in a new session, with the earlier answers", async () => {
    const ctx = await portalCtx(userId);
    expect(await ownResidentId(ctx, deps)).toBe(residentId);
    expect(await getOwnResident(ctx, { residentId }, deps)).toMatchObject({
      nextStep: 1,
      onboardingStatus: "invited",
    });
    // Step 2 can't come before step 1.
    expect(
      await codeOf(
        saveOnboardingStep(ctx, { residentId, step: 2, idDocType: "pan", idNumber: "X" }, deps),
      ),
    ).toBe("INVALID_TRANSITION");
    await saveOnboardingStep(
      ctx,
      {
        residentId,
        step: 1,
        phone: "98450 22222",
        emergencyName: "Parent",
        emergencyPhone: "98450 33333",
        emergencyRelation: "Mother",
      },
      deps,
    );
    // Step 2 needs the ID and the agreement uploaded first.
    expect(
      await fieldErrorsOf(
        saveOnboardingStep(
          ctx,
          { residentId, step: 2, idDocType: "pan", idNumber: "ABCDE1234F" },
          deps,
        ),
      ),
    ).toEqual(["documents"]);
    await upload(ctx, "id_proof");
    await upload(ctx, "agreement");
    await saveOnboardingStep(
      ctx,
      { residentId, step: 2, idDocType: "pan", idNumber: "ABCDE1234F" },
      deps,
    );

    // A new session (a fresh context) continues at step 3 with the saved answers.
    const resumed = await getOwnResident(await portalCtx(userId), { residentId }, deps);
    expect(resumed).toMatchObject({
      nextStep: 3,
      stepsDone: 2,
      onboardingStatus: "in_progress",
      phone: "+919845022222",
      emergencyName: "Parent",
      idDocLast4: "234F",
      uploaded: { id_proof: true, agreement: true },
    });
  });

  it("submits once the rules are accepted, and is then closed to further saves", async () => {
    const ctx = await portalCtx(userId);
    expect(
      await fieldErrorsOf(
        saveOnboardingStep(
          ctx,
          { residentId, step: 3, rulesAccepted: false as unknown as true },
          deps,
        ),
      ),
    ).toEqual(["rulesAccepted"]);
    await saveOnboardingStep(ctx, { residentId, step: 3, rulesAccepted: true }, deps);
    expect(await getOwnResident(ctx, { residentId }, deps)).toMatchObject({
      onboardingStatus: "submitted",
      nextStep: 4,
    });
    expect(
      await codeOf(saveOnboardingStep(ctx, { residentId, step: 3, rulesAccepted: true }, deps)),
    ).toBe("INVALID_TRANSITION");
    // Staff see "submitted" in the list filter.
    const submitted = await listResidents(org.ownerCtx, { onboarding: "submitted" }, deps);
    expect(submitted.residents.map((r) => r.id)).toContain(residentId);
    const { rows } = await withTenant(
      org.ownerCtx,
      (tx) =>
        tx.execute<{ action: string }>(
          sql`select action from audit_log where org_id = ${org.orgId}
                and entity_id = ${residentId} and action like 'resident.onboarding%' order by id`,
        ),
      database,
    );
    expect(rows.map((r) => r.action)).toEqual([
      "resident.onboarding_saved",
      "resident.onboarding_saved",
      "resident.onboarding_submitted",
    ]);
  });

  it("changes only phone and emergency contact on the profile; the email stays", async () => {
    const ctx = await portalCtx(userId);
    const before = await getOwnResident(ctx, { residentId }, deps);
    await updateOwnProfile(
      ctx,
      {
        residentId,
        phone: "9845044444",
        emergencyName: "Father",
        emergencyPhone: "",
        emergencyRelation: "",
      },
      deps,
    );
    const after = await getOwnResident(ctx, { residentId }, deps);
    expect(after).toMatchObject({
      phone: "+919845044444",
      emergencyName: "Father",
      email: before.email,
    });
  });

  it("never reads or changes another resident's record (NOT_FOUND)", async () => {
    const ctx = await portalCtx(userId);
    expect(await codeOf(getOwnResident(ctx, { residentId: otherResidentId }, deps))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(
        saveOnboardingStep(
          ctx,
          { residentId: otherResidentId, step: 3, rulesAccepted: true },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        updateOwnProfile(
          ctx,
          {
            residentId: otherResidentId,
            phone: "9845055555",
            emergencyName: "",
            emergencyPhone: "",
            emergencyRelation: "",
          },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        requestUpload(
          ctx,
          {
            residentId: otherResidentId,
            kind: "photo",
            fileName: "a.png",
            contentType: "image/png",
            sizeBytes: 10,
          },
          deps,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  it("a resident can't use the staff services, and can't verify themselves", async () => {
    const ctx = await portalCtx(userId);
    expect(await codeOf(listResidents(ctx, {}, deps))).toBe("FORBIDDEN");
    expect(await codeOf(setVerificationStatus(ctx, { residentId, status: "verified" }, deps))).toBe(
      "FORBIDDEN",
    );
    // And staff are not the resident's own onboarding.
    expect(
      await codeOf(
        saveOnboardingStep(org.ownerCtx, { residentId, step: 3, rulesAccepted: true }, deps),
      ),
    ).toBe("FORBIDDEN");
  });
});
