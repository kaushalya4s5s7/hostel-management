import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import * as schema from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { fakeClock } from "@/server/adapters/clock";
import { AppError } from "@/server/errors";
import { createAuth } from "@/server/identity/auth";
import { resolveCtx, type Ctx } from "@/server/identity/ctx";
import {
  acceptInvitation,
  inviteStaff,
  listStaff,
  readInvitation,
  resendInvitation,
  revokeInvitation,
  type InvitationDeps,
  type InvitationMail,
} from "@/server/identity/invitations";
import { signUpOwner } from "@/server/identity/sign-up";
import { createLogger } from "@/server/logger";
import { ensureDemoSubscription } from "@/server/subscriptions/service";
import { appDatabaseUrl } from "../support/database";

/**
 * Staff invitations against the real database as app_rw (identity-and-access-07): invite,
 * re-send, revoke (AC10), accept as a new or an existing account (AC11), the password policy at
 * acceptance (AC2), isolation between organisations (AC15) and the audit rows (AC20). The pool
 * has several connections so that concurrent acceptances really race.
 */
const pool = new Pool({ connectionString: appDatabaseUrl(), max: 8 });
const database = drizzle({ client: pool, schema });

const config = {
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-invites",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  APP_ENV: "test" as const,
  OTP_VALID_MINUTES: 10,
  OTP_MAX_ATTEMPTS: 3,
  SESSION_DAYS: 7,
  PRIVILEGED_SESSION_HOURS: 12,
  SIGN_IN_MAX_FAILURES: 5,
  SIGN_IN_WINDOW_MINUTES: 15,
  SIGN_IN_MAX_PER_IP: 30,
  MFA_MAX_FAILURES: 10,
  MFA_LOCKOUT_MINUTES: 15,
};
const auth = createAuth({
  database,
  config,
  sendCode: async () => {},
  logger: createLogger({ level: "silent" }),
});

const run = randomUUID().slice(0, 8);
const PASSWORD = "blue mango rides daily";
const DAY = 24 * 60 * 60 * 1000;
const clock = fakeClock("2026-12-07T10:00:00Z");

const sent: InvitationMail[] = [];
const limits = {
  INVITATION_VALID_DAYS: 7,
  INVITE_ACCEPT_MAX_ATTEMPTS: 1000,
  INVITE_ACCEPT_WINDOW_MINUTES: 15,
  PRIVILEGED_SESSION_HOURS: 12,
};
const deps: InvitationDeps = {
  database,
  clock,
  auth,
  limits,
  deliver: async (mail) => {
    sent.push(mail);
    return true;
  },
};

type Org = { orgId: string; slug: string; ownerId: string; ownerEmail: string };
let sunrise: Org;
let lotus: Org;
let demo: Org;
let adminId = "";
const staffIds: Record<string, string> = {};

async function verifiedOwner(label: string): Promise<Org> {
  const email = `${label}-${run}@invite.example`;
  const result = await signUpOwner(
    { name: label, email, password: PASSWORD, orgName: `${label} PG ${run}` },
    { auth, database },
  );
  await database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.id, result.userId));
  return { orgId: result.orgId, slug: result.slug, ownerId: result.userId, ownerEmail: email };
}

async function addUser(id: string, email = `${id}@invite.example`) {
  await database.insert(schema.user).values({ id, name: id, email, emailVerified: true });
}

async function addMembership(orgId: string, userId: string, role: Ctx["role"]) {
  await withTenant(
    { orgId },
    (tx) =>
      tx.insert(schema.memberships).values({ orgId, userId, role, allProperties: true }).execute(),
    database,
  );
}

async function ctxOf(userId: string, slug: string): Promise<Ctx> {
  const result = await resolveCtx(
    database,
    {
      sessionId: `s-${userId}`,
      userId,
      name: userId,
      email: `${userId}@session.example`,
      emailVerified: true,
      // Enrolled, so an owner/admin context resolves (MFA enforcement is tested in mfa.test.ts).
      twoFactorEnabled: true,
      activeMembershipId: null,
    },
    slug,
  );
  if (result.status !== "ok") throw new Error(`no ctx for ${userId} in ${slug}`);
  return result.ctx;
}

/** The raw token of the newest mail sent to `email` (the last path segment of its link). */
function tokenFor(email: string): string {
  const mail = sent.findLast((m) => m.to === email);
  if (!mail) throw new Error(`no invitation mail to ${email}`);
  return decodeURIComponent(new URL(mail.link).pathname.split("/").pop()!);
}

function freshEmail(label: string): string {
  return `${label}-${randomUUID().slice(0, 8)}@invite.example`;
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    // Schema failures: action() turns a ZodError into VALIDATION_FAILED.
    if (error instanceof ZodError) return "VALIDATION_FAILED";
    throw error;
  }
  return "OK";
}

async function invitationRow(orgId: string, id: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const [row] = await tx.select().from(schema.invitations).where(eq(schema.invitations.id, id));
      return row;
    },
    database,
  );
}

async function auditRows(orgId: string, entityId: string) {
  return withTenant(
    { orgId },
    async (tx) => {
      const { rows } = await tx.execute<{
        action: string;
        actor_user_id: string | null;
        actor_role: string | null;
        entity_type: string;
        row_text: string;
      }>(sql`select action, actor_user_id, actor_role, entity_type, a::text as row_text
               from audit_log a where entity_id = ${entityId} order by id`);
      return rows;
    },
    database,
  );
}

async function membershipsOf(orgId: string, userId: string) {
  return withTenant(
    { orgId },
    (tx) =>
      tx
        .select({
          id: schema.memberships.id,
          role: schema.memberships.role,
          status: schema.memberships.status,
          allProperties: schema.memberships.allProperties,
        })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.userId, userId))),
    database,
  );
}

async function userByEmail(email: string) {
  const [row] = await database.select().from(schema.user).where(eq(schema.user.email, email));
  return row;
}

beforeAll(async () => {
  sunrise = await verifiedOwner("sunrise");
  lotus = await verifiedOwner("lotus");
  const demoId = randomUUID();
  await database
    .insert(schema.organizations)
    .values({ id: demoId, name: `Demo ${run}`, slug: `demo-inv-${run}`, isDemo: true });
  // Every real organisation has a subscription (the seed gives the demo one).
  await withTenant({ orgId: demoId }, (tx) => ensureDemoSubscription(tx, demoId), database);
  const demoOwner = `demo-owner-${run}`;
  await addUser(demoOwner);
  await addMembership(demoId, demoOwner, "owner");
  demo = { orgId: demoId, slug: `demo-inv-${run}`, ownerId: demoOwner, ownerEmail: "" };

  adminId = `admin-${run}`;
  await addUser(adminId);
  await addMembership(sunrise.orgId, adminId, "admin");
  for (const role of ["warden", "accountant", "maintenance"] as const) {
    staffIds[role] = `${role}-${run}`;
    await addUser(staffIds[role]);
    await addMembership(sunrise.orgId, staffIds[role], role);
  }
});

afterAll(() => pool.end());

describe("inviteStaff (AC10)", () => {
  // AC10: an owner may invite every staff role.
  it("lets an owner invite every staff role, storing only a hash of the token", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    for (const role of ["owner", "admin", "warden", "accountant", "maintenance"] as const) {
      const email = freshEmail(role);
      const { invitationId } = await inviteStaff(owner, { email, role }, deps);
      const token = tokenFor(email);
      const secret = token.split(".")[1]!;
      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url

      const row = await invitationRow(sunrise.orgId, invitationId);
      expect(row).toMatchObject({ email, role, allProperties: true, invitedBy: sunrise.ownerId });
      expect(row!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      // AC10: the raw token (or its secret part) appears nowhere in the stored rows.
      const stored = JSON.stringify(row);
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(secret);
      for (const audit of await auditRows(sunrise.orgId, invitationId)) {
        expect(audit.row_text).not.toContain(secret);
      }
    }
  });

  // Doc 02 §2.8: the link is valid INVITATION_VALID_DAYS, counted from the Clock.
  it("expires the invitation INVITATION_VALID_DAYS after the Clock's now", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const { invitationId } = await inviteStaff(
      owner,
      { email: freshEmail("expiry"), role: "warden" },
      deps,
    );
    const row = await invitationRow(sunrise.orgId, invitationId);
    expect(row!.expiresAt.getTime()).toBe(clock.now().getTime() + 7 * DAY);
  });

  // Spec edge case: `A@X.com ` and `a@x.com` are the same person.
  it("normalises the email and mails the invitee a link to /invite/<token>", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("case");
    const { invitationId } = await inviteStaff(
      owner,
      { email: `  ${email.toUpperCase()} `, role: "warden" },
      deps,
    );
    expect((await invitationRow(sunrise.orgId, invitationId))!.email).toBe(email);
    const mail = sent.findLast((m) => m.to === email)!;
    expect(mail).toMatchObject({ orgId: sunrise.orgId, role: "warden", demo: false });
    expect(new URL(mail.link).pathname).toMatch(/^\/invite\/[^/]+$/);
  });

  // AC10: an admin can invite up to admin; owner is above them.
  it("lets an admin invite admin and below, and refuses owner with ROLE_NOT_ASSIGNABLE", async () => {
    const admin = await ctxOf(adminId, sunrise.slug);
    for (const role of ["admin", "warden", "accountant", "maintenance"] as const) {
      expect(await codeOf(inviteStaff(admin, { email: freshEmail(role), role }, deps))).toBe("OK");
    }
    expect(await codeOf(inviteStaff(admin, { email: freshEmail("o"), role: "owner" }, deps))).toBe(
      "ROLE_NOT_ASSIGNABLE",
    );
  });

  // Residents are invited by feature 3, never through staff invitations.
  it("refuses the resident role with ROLE_NOT_ASSIGNABLE, even for an owner", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    expect(
      await codeOf(inviteStaff(owner, { email: freshEmail("r"), role: "resident" }, deps)),
    ).toBe("ROLE_NOT_ASSIGNABLE");
  });

  // AC10: warden, accountant and maintenance can't manage staff.
  it.each(["warden", "accountant", "maintenance"])("refuses a %s with FORBIDDEN", async (role) => {
    const member = await ctxOf(staffIds[role]!, sunrise.slug);
    const before = sent.length;
    expect(
      await codeOf(inviteStaff(member, { email: freshEmail("x"), role: "warden" }, deps)),
    ).toBe("FORBIDDEN");
    expect(sent.length).toBe(before);
  });

  // AC10: an active member with that role can't be invited to it again.
  it("answers ALREADY_MEMBER for an active member with the same role, whatever the case", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = `${staffIds.warden}@invite.example`;
    expect(
      await codeOf(inviteStaff(owner, { email: ` ${email.toUpperCase()}`, role: "warden" }, deps)),
    ).toBe("ALREADY_MEMBER");
    // Another role for the same person is fine (a user may hold several roles).
    expect(await codeOf(inviteStaff(owner, { email, role: "accountant" }, deps))).toBe("OK");
  });

  // Spec edge case: a member revoked in this organisation may be invited again.
  it("allows inviting a revoked member again, and acceptance reactivates the membership", async () => {
    const id = `revoked-${run}`;
    const email = `${id}@invite.example`;
    await addUser(id);
    await addMembership(sunrise.orgId, id, "maintenance");
    await withTenant(
      sunrise,
      (tx) =>
        tx
          .update(schema.memberships)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(schema.memberships.userId, id))
          .execute(),
      database,
    );
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    await inviteStaff(owner, { email, role: "maintenance" }, deps);
    await acceptInvitation({ token: tokenFor(email) }, { userId: id, client: "c-revoked" }, deps);
    const rows = await membershipsOf(sunrise.orgId, id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "maintenance", status: "active" });
  });

  // Inviting the same email and role again re-sends the pending invitation (no duplicate).
  it("re-sends a pending invitation for the same email and role instead of duplicating it", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("twice");
    const first = await inviteStaff(owner, { email, role: "warden" }, deps);
    const oldToken = tokenFor(email);
    const second = await inviteStaff(owner, { email, role: "warden" }, deps);
    expect(second.invitationId).toBe(first.invitationId);
    expect(await codeOf(readInvitation(oldToken, deps))).toBe("INVITE_INVALID");
    expect(await readInvitation(tokenFor(email), deps)).toMatchObject({ email });
    expect((await auditRows(sunrise.orgId, first.invitationId)).map((r) => r.action)).toEqual([
      "invitation.created",
      "invitation.resent",
    ]);
  });

  // ADR-021: invitations to the demo organisation are captured, never sent.
  it("marks demo-organisation invitations as demo mail", async () => {
    const owner = await ctxOf(demo.ownerId, demo.slug);
    const email = freshEmail("demo");
    await inviteStaff(owner, { email, role: "warden" }, deps);
    expect(sent.findLast((m) => m.to === email)).toMatchObject({ demo: true, orgId: demo.orgId });
  });

  // AC20: one audit row, actor and role, no token.
  it("writes one invitation.created audit row in the transaction", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const { invitationId } = await inviteStaff(
      owner,
      { email: freshEmail("audit"), role: "warden" },
      deps,
    );
    const rows = await auditRows(sunrise.orgId, invitationId);
    expect(rows.map((r) => r.action)).toEqual(["invitation.created"]);
    expect(rows[0]).toMatchObject({
      actor_user_id: sunrise.ownerId,
      actor_role: "owner",
      entity_type: "invitation",
    });
  });
});

describe("resend and revoke (AC10)", () => {
  // AC10: re-sending issues a new token and invalidates the previous link.
  it("re-sending invalidates the previous link and the new one works", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("resend");
    const { invitationId } = await inviteStaff(owner, { email, role: "warden" }, deps);
    const first = tokenFor(email);
    const { mailed } = await resendInvitation(owner, { invitationId }, deps);
    expect(mailed).toBe(true);
    const second = tokenFor(email);
    expect(second).not.toBe(first);

    expect(await codeOf(readInvitation(first, deps))).toBe("INVITE_INVALID");
    expect(
      await codeOf(
        acceptInvitation(
          { token: first, name: "Old", password: PASSWORD },
          { userId: null, client: "c-resend" },
          deps,
        ),
      ),
    ).toBe("INVITE_INVALID");
    expect(await readInvitation(second, deps)).toMatchObject({ email, role: "warden" });
    expect((await auditRows(sunrise.orgId, invitationId)).map((r) => r.action)).toEqual([
      "invitation.created",
      "invitation.resent",
    ]);
  });

  // Re-sending an expired invitation gives it a fresh validity period.
  it("re-sending an expired invitation renews its expiry from now", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const local = fakeClock(clock.now());
    const own = { ...deps, clock: local };
    const email = freshEmail("renew");
    const { invitationId } = await inviteStaff(owner, { email, role: "warden" }, own);
    local.advance(8 * DAY);
    expect(await codeOf(readInvitation(tokenFor(email), own))).toBe("INVITE_EXPIRED");
    await resendInvitation(owner, { invitationId }, own);
    expect(await readInvitation(tokenFor(email), own)).toMatchObject({ email });
    expect((await invitationRow(sunrise.orgId, invitationId))!.expiresAt.getTime()).toBe(
      local.now().getTime() + 7 * DAY,
    );
  });

  // AC10: a pending invitation can be revoked; its link stops working.
  it("revoking makes the link invalid and is audited", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("revoke");
    const { invitationId } = await inviteStaff(owner, { email, role: "warden" }, deps);
    await revokeInvitation(owner, { invitationId }, deps);
    expect(await codeOf(readInvitation(tokenFor(email), deps))).toBe("INVITE_INVALID");
    expect(await codeOf(resendInvitation(owner, { invitationId }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(revokeInvitation(owner, { invitationId }, deps))).toBe("NOT_FOUND");
    expect((await auditRows(sunrise.orgId, invitationId)).map((r) => r.action)).toEqual([
      "invitation.created",
      "invitation.revoked",
    ]);
  });

  // `staff.manage` "≤ admin": an admin can't touch an owner invitation.
  it("refuses an admin re-sending or revoking an owner invitation with FORBIDDEN", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const admin = await ctxOf(adminId, sunrise.slug);
    const { invitationId } = await inviteStaff(
      owner,
      { email: freshEmail("own"), role: "owner" },
      deps,
    );
    expect(await codeOf(resendInvitation(admin, { invitationId }, deps))).toBe("FORBIDDEN");
    expect(await codeOf(revokeInvitation(admin, { invitationId }, deps))).toBe("FORBIDDEN");
    const warden = await ctxOf(staffIds.warden!, sunrise.slug);
    expect(await codeOf(revokeInvitation(warden, { invitationId }, deps))).toBe("FORBIDDEN");
  });

  // An accepted invitation is no longer pending.
  it("can't re-send or revoke an accepted invitation", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("done");
    const { invitationId } = await inviteStaff(owner, { email, role: "warden" }, deps);
    await acceptInvitation(
      { token: tokenFor(email), name: "Done", password: PASSWORD },
      { userId: null, client: "c-done" },
      deps,
    );
    expect(await codeOf(resendInvitation(owner, { invitationId }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(revokeInvitation(owner, { invitationId }, deps))).toBe("NOT_FOUND");
  });

  // AC15: another organisation's invitation id is NOT_FOUND and nothing changes there.
  it("treats another organisation's invitation as NOT_FOUND and leaves it unchanged", async () => {
    const lotusOwner = await ctxOf(lotus.ownerId, lotus.slug);
    const email = freshEmail("lotus");
    const { invitationId } = await inviteStaff(lotusOwner, { email, role: "warden" }, deps);
    const token = tokenFor(email);
    const sunriseOwner = await ctxOf(sunrise.ownerId, sunrise.slug);
    expect(await codeOf(revokeInvitation(sunriseOwner, { invitationId }, deps))).toBe("NOT_FOUND");
    expect(await codeOf(resendInvitation(sunriseOwner, { invitationId }, deps))).toBe("NOT_FOUND");
    expect(tokenFor(email)).toBe(token);
    const row = await invitationRow(lotus.orgId, invitationId);
    expect(row!.revokedAt).toBeNull();
    expect(await readInvitation(token, deps)).toMatchObject({ email });
  });
});

describe("listStaff", () => {
  // Staff page: members (name, email, role, status, MFA) and pending invitations.
  it("lists the organisation's members and pending invitations only", async () => {
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const email = freshEmail("listed");
    const { invitationId } = await inviteStaff(owner, { email, role: "accountant" }, deps);
    const staff = await listStaff(owner, deps);
    expect(staff.members).toContainEqual(
      expect.objectContaining({
        userId: sunrise.ownerId,
        email: sunrise.ownerEmail,
        role: "owner",
        status: "active",
        mfaEnabled: false,
      }),
    );
    expect(staff.invitations).toContainEqual(
      expect.objectContaining({ id: invitationId, email, role: "accountant", expired: false }),
    );
    expect(staff.members.some((m) => m.userId === lotus.ownerId)).toBe(false);
    const warden = await ctxOf(staffIds.warden!, sunrise.slug);
    expect(await codeOf(listStaff(warden, deps))).toBe("FORBIDDEN");
  });
});

describe("acceptInvitation (AC11)", () => {
  async function invite(role: Ctx["role"], email = freshEmail(role), org = sunrise) {
    const owner = await ctxOf(org.ownerId, org.slug);
    const { invitationId } = await inviteStaff(owner, { email, role }, deps);
    return { email, invitationId, token: tokenFor(email) };
  }

  // AC11: shows organisation and role before accepting.
  it("reads an invitation: organisation, role, email and whether an account exists", async () => {
    const { email, token } = await invite("warden");
    expect(await readInvitation(token, deps)).toEqual({
      orgName: `sunrise PG ${run}`,
      orgSlug: sunrise.slug,
      role: "warden",
      email,
      accountExists: false,
      minPasswordLength: 15,
      viewer: null,
    });
  });

  // AC11: a new person gets a verified account and an active membership.
  it("creates a verified account with a usable password and an active membership", async () => {
    const { email, invitationId, token } = await invite("warden");
    const result = await acceptInvitation(
      { token, name: "  Ravi Kumar ", password: "a long warden passphrase" },
      { userId: null, client: "c-new" },
      deps,
    );
    expect(result).toEqual({ orgSlug: sunrise.slug, newAccount: true });
    const created = await userByEmail(email);
    expect(created).toMatchObject({ name: "Ravi Kumar", emailVerified: true });
    expect(await membershipsOf(sunrise.orgId, created!.id)).toEqual([
      expect.objectContaining({ role: "warden", status: "active", allProperties: true }),
    ]);
    // The password set at acceptance signs them in.
    const signIn = await auth.api.signInEmail({
      body: { email, password: "a long warden passphrase" },
    });
    expect(signIn.user.id).toBe(created!.id);

    const row = await invitationRow(sunrise.orgId, invitationId);
    expect(row!.acceptedAt?.getTime()).toBe(clock.now().getTime());
    const audit = await auditRows(sunrise.orgId, invitationId);
    expect(audit.map((r) => r.action)).toEqual(["invitation.created", "invitation.accepted"]);
    expect(audit[1]).toMatchObject({ actor_user_id: created!.id, actor_role: "warden" });
    expect(audit[1]!.row_text).not.toContain("a long warden passphrase");
  });

  // AC11: an existing account signed in with the invited email gets the membership added.
  it("adds the membership to the signed-in account with the invited email", async () => {
    const { token } = await invite("admin", lotus.ownerEmail);
    expect(await readInvitation(token, deps)).toMatchObject({ accountExists: true });
    expect(await readInvitation(token, deps, lotus.ownerId)).toMatchObject({ viewer: "invitee" });
    expect(await readInvitation(token, deps, sunrise.ownerId)).toMatchObject({ viewer: "other" });
    const result = await acceptInvitation(
      { token },
      { userId: lotus.ownerId, client: "c-existing" },
      deps,
    );
    expect(result).toEqual({ orgSlug: sunrise.slug, newAccount: false });
    expect(await membershipsOf(sunrise.orgId, lotus.ownerId)).toEqual([
      expect.objectContaining({ role: "admin", status: "active" }),
    ]);
    const ctx = await ctxOf(lotus.ownerId, sunrise.slug);
    expect(ctx.role).toBe("admin");
  });

  // AC11: signed in as someone else → INVITE_EMAIL_MISMATCH, and the invitation stays usable.
  it("refuses a different signed-in email with INVITE_EMAIL_MISMATCH", async () => {
    const { email, token } = await invite("warden");
    expect(
      await codeOf(acceptInvitation({ token }, { userId: lotus.ownerId, client: "c-mm" }, deps)),
    ).toBe("INVITE_EMAIL_MISMATCH");
    expect(await readInvitation(token, deps)).toMatchObject({ email });
  });

  // An existing account must sign in first: nobody sets a password on it through a link.
  it("refuses a new-account acceptance for an email that already has an account", async () => {
    const { token } = await invite("warden", lotus.ownerEmail);
    expect(
      await codeOf(
        acceptInvitation(
          { token, name: "Intruder", password: "a different long passphrase" },
          { userId: null, client: "c-taken" },
          deps,
        ),
      ),
    ).toBe("EMAIL_TAKEN");
    // The owner's own password still works; the invitation is still pending.
    await auth.api.signInEmail({ body: { email: lotus.ownerEmail, password: PASSWORD } });
    expect(await readInvitation(token, deps)).toMatchObject({ accountExists: true });
  });

  // AC11: used, expired, unknown and malformed tokens.
  it("answers INVITE_USED for a used token", async () => {
    const { token } = await invite("warden");
    await acceptInvitation(
      { token, name: "First", password: PASSWORD },
      { userId: null, client: "c-used" },
      deps,
    );
    expect(await codeOf(readInvitation(token, deps))).toBe("INVITE_USED");
    expect(
      await codeOf(
        acceptInvitation(
          { token, name: "Second", password: PASSWORD },
          { userId: null, client: "c-used" },
          deps,
        ),
      ),
    ).toBe("INVITE_USED");
  });

  it("answers INVITE_EXPIRED after INVITATION_VALID_DAYS (fake clock), and accepts just before", async () => {
    const local = fakeClock(clock.now());
    const own = { ...deps, clock: local };
    const owner = await ctxOf(sunrise.ownerId, sunrise.slug);
    const early = freshEmail("early");
    const late = freshEmail("late");
    await inviteStaff(owner, { email: early, role: "warden" }, own);
    await inviteStaff(owner, { email: late, role: "warden" }, own);

    local.advance(7 * DAY - 1000);
    expect(
      await codeOf(
        acceptInvitation(
          { token: tokenFor(early), name: "Early", password: PASSWORD },
          { userId: null, client: "c-exp" },
          own,
        ),
      ),
    ).toBe("OK");
    local.advance(1000);
    expect(await codeOf(readInvitation(tokenFor(late), own))).toBe("INVITE_EXPIRED");
    expect(
      await codeOf(
        acceptInvitation(
          { token: tokenFor(late), name: "Late", password: PASSWORD },
          { userId: null, client: "c-exp" },
          own,
        ),
      ),
    ).toBe("INVITE_EXPIRED");
    expect(await userByEmail(late)).toBeUndefined();
  });

  it.each([
    ["an unknown token", `${randomUUID()}.${"A".repeat(43)}`],
    ["a token of a real organisation with a wrong secret", ""],
    ["a malformed token", "not-a-token"],
    ["an empty token", ""],
  ])("answers INVITE_INVALID for %s", async (label, raw) => {
    const token =
      label === "a token of a real organisation with a wrong secret"
        ? `${sunrise.orgId}.${"B".repeat(43)}`
        : raw;
    expect(await codeOf(readInvitation(token, deps))).toBe("INVITE_INVALID");
    expect(
      await codeOf(
        acceptInvitation(
          { token, name: "Nobody", password: PASSWORD },
          { userId: null, client: "c-invalid" },
          deps,
        ),
      ),
    ).toBe("INVITE_INVALID");
  });

  // AC11: two concurrent acceptances of one token create exactly one membership.
  it("lets exactly one of several concurrent new-account acceptances win", async () => {
    const { email, token } = await invite("warden");
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        codeOf(
          acceptInvitation(
            { token, name: `Racer ${i}`, password: PASSWORD },
            { userId: null, client: `c-race-${i}` },
            deps,
          ),
        ),
      ),
    );
    expect(results.filter((r) => r === "OK")).toHaveLength(1);
    // The losers lost on the invitation (used) or on the account its winner just created.
    for (const r of results.filter((r) => r !== "OK")) {
      expect(["INVITE_USED", "EMAIL_TAKEN"]).toContain(r);
    }
    const created = await userByEmail(email);
    expect(await membershipsOf(sunrise.orgId, created!.id)).toHaveLength(1);
  });

  // Doc 02 §2.8 (ticket 03 review B3): an existing account that accepts owner or admin gets its
  // sessions capped like a privileged sign-in, never extending a cap it already has.
  it("caps the accepting user's sessions when the role is owner or admin", async () => {
    const email = freshEmail("capped");
    await invite("warden", email);
    await acceptInvitation(
      { token: tokenFor(email), name: "Capped", password: PASSWORD },
      { userId: null, client: "c-cap" },
      deps,
    );
    const first = await auth.api.signInEmail({ body: { email, password: PASSWORD } });
    const second = await auth.api.signInEmail({ body: { email, password: PASSWORD } });
    const userId = first.user.id;
    const sessions = () =>
      database
        .select({
          token: schema.session.token,
          createdAt: schema.session.createdAt,
          cap: schema.session.absoluteExpiresAt,
        })
        .from(schema.session)
        .where(eq(schema.session.userId, userId));
    // A warden's sessions slide: no cap yet.
    expect((await sessions()).map((s) => s.cap)).toEqual([null, null]);
    // One session already has a tighter cap: it must not move.
    await database
      .update(schema.session)
      .set({ absoluteExpiresAt: sql`${schema.session.createdAt} + interval '1 hour'` })
      .where(eq(schema.session.token, second.token));

    // Another warden-level role changes nothing.
    await invite("accountant", email);
    await acceptInvitation({ token: tokenFor(email) }, { userId, client: "c-cap" }, deps);
    const afterAccountant = await sessions();
    expect(afterAccountant.find((s) => s.token === first.token)!.cap).toBeNull();

    await invite("admin", email);
    await acceptInvitation({ token: tokenFor(email) }, { userId, client: "c-cap" }, deps);
    const HOUR = 60 * 60 * 1000;
    for (const row of await sessions()) {
      const expected = row.token === second.token ? 1 : 12;
      expect(row.cap!.getTime()).toBe(row.createdAt.getTime() + expected * HOUR);
    }
  });

  it("lets exactly one of several concurrent signed-in acceptances win", async () => {
    const id = `racer-${run}`;
    await addUser(id);
    const { invitationId, token } = await invite("accountant", `${id}@invite.example`);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        codeOf(acceptInvitation({ token }, { userId: id, client: "c-race-in" }, deps)),
      ),
    );
    expect(results.filter((r) => r === "OK")).toHaveLength(1);
    expect(results.filter((r) => r === "INVITE_USED")).toHaveLength(5);
    expect(await membershipsOf(sunrise.orgId, id)).toHaveLength(1);
    const accepted = (await auditRows(sunrise.orgId, invitationId)).filter(
      (r) => r.action === "invitation.accepted",
    );
    expect(accepted).toHaveLength(1);
  });

  // Rate limit: attempts per client within the window, stored in the database.
  it("rate limits acceptance attempts per client with RATE_LIMITED", async () => {
    const tight = {
      ...deps,
      limits: { ...limits, INVITE_ACCEPT_MAX_ATTEMPTS: 3, INVITE_ACCEPT_WINDOW_MINUTES: 15 },
    };
    const client = `c-limit-${run}`;
    const bad = `${randomUUID()}.${"C".repeat(43)}`;
    for (let i = 0; i < 3; i++) {
      expect(await codeOf(acceptInvitation({ token: bad }, { userId: null, client }, tight))).toBe(
        "INVITE_INVALID",
      );
    }
    expect(await codeOf(acceptInvitation({ token: bad }, { userId: null, client }, tight))).toBe(
      "RATE_LIMITED",
    );
    // Even a valid token is refused for that client until the window passes.
    const { token } = await invite("warden");
    expect(
      await codeOf(
        acceptInvitation({ token, name: "W", password: PASSWORD }, { userId: null, client }, tight),
      ),
    ).toBe("RATE_LIMITED");
    // Another client is unaffected; after the window the first may try again.
    expect(
      await codeOf(
        acceptInvitation({ token: bad }, { userId: null, client: `${client}-b` }, tight),
      ),
    ).toBe("INVITE_INVALID");
    const later = {
      ...tight,
      clock: fakeClock(new Date(clock.now().getTime() + 15 * 60 * 1000 + 1)),
    };
    expect(await codeOf(acceptInvitation({ token: bad }, { userId: null, client }, later))).toBe(
      "INVITE_INVALID",
    );
  });

  // Review of ticket 07 (as ticket 03's B1): one client holds a whole IPv6 /64, and an
  // IPv4-mapped address is its IPv4 address, so neither buys extra attempts.
  it("counts every address of one IPv6 /64, and an IPv4-mapped address, as one client", async () => {
    const tight = {
      ...deps,
      limits: { ...limits, INVITE_ACCEPT_MAX_ATTEMPTS: 2, INVITE_ACCEPT_WINDOW_MINUTES: 15 },
    };
    const bad = `${randomUUID()}.${"D".repeat(43)}`;
    const hex = run.slice(0, 4);
    const prefix = `2001:db8:${hex}:1`;
    const v6 = [`${prefix}::1`, `${prefix}::2`, `${prefix}:ffff:0:0:3`];
    for (const client of v6.slice(0, 2)) {
      expect(await codeOf(acceptInvitation({ token: bad }, { userId: null, client }, tight))).toBe(
        "INVITE_INVALID",
      );
    }
    expect(
      await codeOf(acceptInvitation({ token: bad }, { userId: null, client: v6[2]! }, tight)),
    ).toBe("RATE_LIMITED");

    const octet = Number.parseInt(hex.slice(0, 2), 16);
    const v4 = `198.51.${octet}.7`;
    for (const client of [v4, `::ffff:${v4}`]) {
      expect(await codeOf(acceptInvitation({ token: bad }, { userId: null, client }, tight))).toBe(
        "INVITE_INVALID",
      );
    }
    expect(
      await codeOf(
        acceptInvitation({ token: bad }, { userId: null, client: `::FFFF:${v4}` }, tight),
      ),
    ).toBe("RATE_LIMITED");
  });
});

describe("password policy at acceptance (AC2)", () => {
  async function tokenFor_(role: Ctx["role"], org = sunrise) {
    const owner = await ctxOf(org.ownerId, org.slug);
    const email = freshEmail(`pw-${role}`);
    await inviteStaff(owner, { email, role }, deps);
    return { email, token: tokenFor(email) };
  }
  const accept = (token: string, password: string) =>
    codeOf(
      acceptInvitation(
        { token, name: "Policy", password },
        { userId: null, client: `c-pw-${run}` },
        deps,
      ),
    );

  // AC2: single-factor role → 15+.
  it("needs 15 characters for a warden (14 rejected, 15 accepted)", async () => {
    const { token } = await tokenFor_("warden");
    expect(await readInvitation(token, deps)).toMatchObject({ minPasswordLength: 15 });
    expect(await accept(token, "a".repeat(10) + "bcdz")).toBe("WEAK_PASSWORD");
    expect(await accept(token, "a".repeat(10) + "bcdzq")).toBe("OK");
  });

  // AC2: owner/admin must enrol MFA outside the demo → 8+.
  it("needs 8 characters for an admin (7 rejected, 8 accepted)", async () => {
    const { token } = await tokenFor_("admin");
    expect(await readInvitation(token, deps)).toMatchObject({ minPasswordLength: 8 });
    expect(await accept(token, "qzv7#kp")).toBe("WEAK_PASSWORD");
    expect(await accept(token, "qzv7#kpw")).toBe("OK");
  });

  // ADR-021: no MFA in the demo organisation, so a demo admin is single-factor (15+).
  it("needs 15 characters for an admin of the demo organisation", async () => {
    const { token } = await tokenFor_("admin", demo);
    expect(await accept(token, "qzv7#kpw")).toBe("WEAK_PASSWORD");
  });

  // AC2: common passwords and over-long ones are refused whatever the client sends.
  it("rejects a common password and one longer than 128 characters", async () => {
    const { token } = await tokenFor_("admin");
    expect(await accept(token, "password123")).toBe("WEAK_PASSWORD");
    expect(await accept(token, "x".repeat(129))).toBe("WEAK_PASSWORD");
    // The failed attempts left the invitation usable.
    expect(await accept(token, "qzv7#kpw and more")).toBe("OK");
  });

  // A new account needs a name and a password.
  it("needs a name and a password for a new account (VALIDATION_FAILED)", async () => {
    const { token } = await tokenFor_("warden");
    expect(
      await codeOf(acceptInvitation({ token }, { userId: null, client: "c-missing" }, deps)),
    ).toBe("VALIDATION_FAILED");
    expect(
      await codeOf(
        acceptInvitation(
          { token, name: "   ", password: PASSWORD },
          { userId: null, client: "c-missing" },
          deps,
        ),
      ),
    ).toBe("VALIDATION_FAILED");
  });
});
