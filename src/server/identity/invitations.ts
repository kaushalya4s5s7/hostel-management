import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { MFA_REQUIRED_ORG_ROLES, ORG_ROLES, type OrgRole } from "@/lib/roles";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import {
  account,
  invitations,
  memberships,
  organizations,
  residents,
  session,
  user,
} from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { env, type Env } from "../env";
import { AppError } from "../errors";
import { sendMail, staffInvitationMail } from "../mail";
import { auth as defaultAuth, type Auth } from "./auth";
import { authorize, type AuthzCtx } from "./authorize";
import { addressThrottleKey, hitThrottle } from "./throttle";
import { normalizeEmail } from "./email";
import { checkPassword, minimumPasswordLength } from "./password";
import { assignableRoles } from "./permissions";
import { capPrivilegedSessions, isPrivilegedRole } from "./privileged";
import { newInvitationToken, parseInvitationToken } from "./invitation-token";

/*
 * Staff invitations (F14.1, ADR-004, ADR-021; spec identity-and-access "Staff").
 *
 * The link is `/invite/<orgId>.<secret>`: 32 random bytes (base64url), and only the SHA-256
 * hash of the whole token is stored. The organisation id in front lets acceptance, which runs
 * before anyone is known to belong to the organisation, look the invitation up inside that
 * organisation's `withTenant` transaction, under RLS like every other tenant read. The id is
 * not a secret (it grants nothing); a forged or altered id simply finds no matching hash.
 * Recorded as an ADR-021 amendment.
 */

/** What staff management needs from the request context (getCtx's `Ctx` satisfies it). */
export type StaffCtx = AuthzCtx & { orgName: string; isDemo: boolean };

/** One invitation email, handed to delivery (the link carries the raw token: never log it). */
export interface InvitationMail {
  to: string;
  orgId: string;
  orgName: string;
  role: OrgRole;
  link: string;
  demo: boolean;
  validDays: number;
}

export type InvitationLimits = Pick<
  Env,
  | "INVITATION_VALID_DAYS"
  | "INVITE_ACCEPT_MAX_ATTEMPTS"
  | "INVITE_ACCEPT_WINDOW_MINUTES"
  | "PRIVILEGED_SESSION_HOURS"
> &
  Partial<Pick<Env, "MAX_PAGE_SIZE" | "BETTER_AUTH_URL">>;

export interface InvitationDeps {
  database?: Database;
  clock?: Clock;
  auth?: Auth;
  limits?: InvitationLimits;
  /** Sends the invitation; `false` when delivery failed (the invitation still stands). */
  deliver?: (mail: InvitationMail) => Promise<boolean>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NAME_MAX = 100;
/** Where `pnpm dev` serves when `BETTER_AUTH_URL` is unset (it is required in production). */
const DEV_ORIGIN = "http://localhost:3000";

const MESSAGES = {
  INVITE_INVALID: "This invitation link isn't valid. Ask the person who invited you for a new one.",
  INVITE_EXPIRED: "This invitation has expired. Ask the person who invited you to send it again.",
  INVITE_USED: "This invitation has already been used. Sign in to continue.",
  INVITE_EMAIL_MISMATCH:
    "This invitation is for a different email address. Sign out, then open the link again.",
  ROLE_NOT_ASSIGNABLE: "You can't give this role.",
  ALREADY_MEMBER: "This person is already a member with this role.",
  EMAIL_TAKEN: "An account with this email already exists. Sign in to accept the invitation.",
  NOT_FOUND: "We couldn't find that invitation. It may have been accepted or revoked.",
} as const;

function fail(code: keyof typeof MESSAGES): never {
  throw new AppError(code, MESSAGES[code]);
}

function resolve(deps: InvitationDeps) {
  const limits = deps.limits ?? env();
  return {
    database: deps.database ?? db(),
    clock: deps.clock ?? systemClock,
    limits,
    auth: () => deps.auth ?? defaultAuth(),
    deliver: deps.deliver ?? deliverInvitation,
  };
}

async function deliverInvitation(mail: InvitationMail): Promise<boolean> {
  return sendMail({
    ...staffInvitationMail({
      organizationName: mail.orgName,
      role: mail.role,
      link: mail.link,
      validDays: mail.validDays,
    }),
    to: mail.to,
    orgId: mail.orgId,
    // ADR-021: invitations to the demo organisation are captured, never sent.
    demo: mail.demo,
  });
}

function inviteLink(limits: InvitationLimits, token: string): string {
  const origin = limits.BETTER_AUTH_URL ?? DEV_ORIGIN;
  return new URL(`/invite/${encodeURIComponent(token)}`, origin).toString();
}

/** Owner and admin must enrol TOTP outside the demo (ADR-021), so 8+ characters suffice. */
function requiresMfa(role: OrgRole, isDemo: boolean): boolean {
  return MFA_REQUIRED_ORG_ROLES.includes(role) && !isDemo;
}

// ---------------------------------------------------------------------------------------------
// Managing invitations (`staff.manage`)
// ---------------------------------------------------------------------------------------------

export const inviteStaffSchema = z.strictObject({
  email: z
    .string()
    .transform(normalizeEmail)
    .pipe(z.email("Enter an email address like name@example.com.")),
  role: z.enum(ORG_ROLES, { error: "Choose a role." }),
});
export type InviteStaffInput = z.input<typeof inviteStaffSchema>;

export const invitationIdSchema = z.strictObject({ invitationId: z.string() });

/**
 * `inviteStaff(email, role)` (doc 03 §3.3, AC10): an owner may invite every staff role, an
 * admin up to admin (`ROLE_NOT_ASSIGNABLE` otherwise, also for resident). `ALREADY_MEMBER` if
 * the email has an active membership with that role here. A pending invitation for the same
 * email and role is re-sent instead of duplicated (its old link stops working). The mail goes
 * out after commit; a delivery failure leaves the invitation in place (re-send works later).
 */
export async function inviteStaff(
  ctx: StaffCtx,
  rawInput: InviteStaffInput,
  deps: InvitationDeps = {},
): Promise<{ invitationId: string; mailed: boolean }> {
  authorize(ctx, "staff.manage");
  const input = inviteStaffSchema.parse(rawInput);
  if (!assignableRoles(ctx.role).includes(input.role)) fail("ROLE_NOT_ASSIGNABLE");
  const { database, clock, limits, deliver } = resolve(deps);

  const { token, tokenHash } = newInvitationToken(ctx.orgId);
  const now = clock.now();
  const expiresAt = new Date(now.getTime() + limits.INVITATION_VALID_DAYS * DAY_MS);

  const invitationId = await withTenant(
    ctx,
    async (tx) => {
      const [member] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(
          and(
            eq(memberships.orgId, ctx.orgId),
            eq(user.email, input.email),
            eq(memberships.role, input.role),
            eq(memberships.status, "active"),
          ),
        )
        .limit(1);
      if (member) fail("ALREADY_MEMBER");

      const findPending = async () => {
        const [row] = await tx
          .select({ id: invitations.id })
          .from(invitations)
          .where(
            and(
              eq(invitations.orgId, ctx.orgId),
              eq(invitations.email, input.email),
              eq(invitations.role, input.role),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .orderBy(desc(invitations.createdAt))
          .limit(1)
          .for("update");
        return row;
      };
      const reissuePending = async (id: string) => {
        await reissue(tx, ctx, id, { tokenHash, expiresAt }, input.role);
        return id;
      };

      const pending = await findPending();
      if (pending) return reissuePending(pending.id);

      // A concurrent call may insert the same pending invitation between the lookup and here
      // (the lock above held no row): the partial unique index refuses the second one, which
      // then re-sends the winner's invitation instead (TD21).
      const [created] = await tx
        .insert(invitations)
        .values({
          orgId: ctx.orgId,
          email: input.email,
          role: input.role,
          allProperties: true,
          tokenHash,
          invitedBy: ctx.userId,
          expiresAt,
          createdAt: now,
        })
        .onConflictDoNothing({
          target: [invitations.orgId, invitations.email, invitations.role],
          where: sql.raw("accepted_at is null and revoked_at is null"),
        })
        .returning({ id: invitations.id });
      if (!created) {
        const winner = await findPending();
        if (!winner) throw new Error("inviteStaff: pending invitation vanished after a conflict");
        return reissuePending(winner.id);
      }
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "invitation.created",
        entity: { type: "invitation", id: created.id },
        after: { role: input.role, expiresAt },
      });
      return created.id;
    },
    database,
  );

  const mailed = await deliver({
    to: input.email,
    orgId: ctx.orgId,
    orgName: ctx.orgName,
    role: input.role,
    link: inviteLink(limits, token),
    demo: ctx.isDemo,
    validDays: limits.INVITATION_VALID_DAYS,
  });
  return { invitationId, mailed };
}

/** A new token and expiry on a pending invitation: the previous link stops working. */
async function reissue(
  tx: Transaction,
  ctx: StaffCtx,
  invitationId: string,
  next: { tokenHash: string; expiresAt: Date },
  role: OrgRole,
): Promise<void> {
  await tx
    .update(invitations)
    .set({ tokenHash: next.tokenHash, expiresAt: next.expiresAt })
    .where(eq(invitations.id, invitationId));
  await recordAudit(tx, {
    orgId: ctx.orgId,
    actor: { userId: ctx.userId, role: ctx.role },
    action: "invitation.resent",
    entity: { type: "invitation", id: invitationId },
    after: { role, expiresAt: next.expiresAt },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The pending invitation `invitationId` of this organisation, locked for the change. Another
 * organisation's id, an unknown one and one no longer pending are all `NOT_FOUND` (RLS hides
 * the first); one whose role is above the caller's ceiling is `FORBIDDEN` (admin vs owner).
 */
async function lockPending(
  tx: Transaction,
  ctx: StaffCtx,
  invitationId: string,
): Promise<{ id: string; email: string; role: OrgRole }> {
  if (!UUID.test(invitationId)) fail("NOT_FOUND");
  const [row] = await tx
    .select({ id: invitations.id, email: invitations.email, role: invitations.role })
    .from(invitations)
    .where(
      and(
        eq(invitations.id, invitationId),
        eq(invitations.orgId, ctx.orgId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .for("update");
  if (!row) fail("NOT_FOUND");
  if (!assignableRoles(ctx.role).includes(row.role)) {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
  return row;
}

/** Re-send (AC10): a new token and a fresh validity period; the previous link stops working. */
export async function resendInvitation(
  ctx: StaffCtx,
  rawInput: z.input<typeof invitationIdSchema>,
  deps: InvitationDeps = {},
): Promise<{ mailed: boolean }> {
  authorize(ctx, "staff.manage");
  const { invitationId } = invitationIdSchema.parse(rawInput);
  const { database, clock, limits, deliver } = resolve(deps);
  const { token, tokenHash } = newInvitationToken(ctx.orgId);
  const expiresAt = new Date(clock.now().getTime() + limits.INVITATION_VALID_DAYS * DAY_MS);

  const row = await withTenant(
    ctx,
    async (tx) => {
      const pending = await lockPending(tx, ctx, invitationId);
      await reissue(tx, ctx, pending.id, { tokenHash, expiresAt }, pending.role);
      return pending;
    },
    database,
  );
  const mailed = await deliver({
    to: row.email,
    orgId: ctx.orgId,
    orgName: ctx.orgName,
    role: row.role,
    link: inviteLink(limits, token),
    demo: ctx.isDemo,
    validDays: limits.INVITATION_VALID_DAYS,
  });
  return { mailed };
}

/** Revoke a pending invitation (AC10): its link stops working. */
export async function revokeInvitation(
  ctx: StaffCtx,
  rawInput: z.input<typeof invitationIdSchema>,
  deps: InvitationDeps = {},
): Promise<void> {
  authorize(ctx, "staff.manage");
  const { invitationId } = invitationIdSchema.parse(rawInput);
  const { database, clock } = resolve(deps);
  await withTenant(
    ctx,
    async (tx) => {
      const pending = await lockPending(tx, ctx, invitationId);
      await tx
        .update(invitations)
        .set({ revokedAt: clock.now() })
        .where(eq(invitations.id, pending.id));
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "invitation.revoked",
        entity: { type: "invitation", id: pending.id },
        before: { role: pending.role },
      });
    },
    database,
  );
}

export interface StaffMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  status: "active" | "revoked";
  mfaEnabled: boolean;
  lastActiveAt: Date | null;
  /** The property scope: every property, or the listed ones (staff roles below admin). */
  allProperties: boolean;
  propertyIds: string[];
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: OrgRole;
  expiresAt: Date;
  expired: boolean;
  createdAt: Date;
}

/**
 * The Staff page (spec "Staff"): members (name, email, role, status, MFA, last active) and
 * pending invitations, at most `MAX_PAGE_SIZE` of each. Residents are listed by feature 3.
 */
export async function listStaff(
  ctx: StaffCtx,
  deps: InvitationDeps = {},
): Promise<{ members: StaffMember[]; invitations: PendingInvitation[] }> {
  authorize(ctx, "staff.manage");
  const { database, clock, limits } = resolve(deps);
  const max = limits.MAX_PAGE_SIZE ?? 100;
  const now = clock.now();
  return withTenant(
    ctx,
    async (tx) => {
      const members = await tx
        .select({
          membershipId: memberships.id,
          userId: memberships.userId,
          name: user.name,
          email: user.email,
          role: memberships.role,
          status: memberships.status,
          mfaEnabled: sql<boolean>`coalesce(${user.twoFactorEnabled}, false)`,
          allProperties: memberships.allProperties,
          propertyIds: sql<string[]>`coalesce((
            select array_agg(mp.property_id::text order by mp.property_id)
              from membership_properties mp
             where mp.membership_id = ${memberships.id}), '{}')`,
          lastActiveAt: sql<Date | null>`(select max(${session.updatedAt}) from ${session}
                                           where ${session.userId} = ${memberships.userId})`.mapWith(
            (value: string | Date | null) => (value === null ? null : new Date(value)),
          ),
        })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(and(eq(memberships.orgId, ctx.orgId), ne(memberships.role, "resident")))
        .orderBy(memberships.status, user.name, memberships.role)
        .limit(max);
      const pending = await tx
        .select({
          id: invitations.id,
          email: invitations.email,
          role: invitations.role,
          expiresAt: invitations.expiresAt,
          createdAt: invitations.createdAt,
        })
        .from(invitations)
        .where(
          and(
            eq(invitations.orgId, ctx.orgId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
            // A resident's invitation belongs to the resident (residents module), not to Staff.
            ne(invitations.role, "resident"),
          ),
        )
        .orderBy(desc(invitations.createdAt), invitations.email)
        .limit(max);
      return {
        members,
        invitations: pending.map((row) => ({
          ...row,
          expired: row.expiresAt.getTime() <= now.getTime(),
        })),
      };
    },
    database,
  );
}

// ---------------------------------------------------------------------------------------------
// Accepting (public: the token is the credential)
// ---------------------------------------------------------------------------------------------

export interface InvitationPreview {
  orgName: string;
  orgSlug: string;
  role: OrgRole;
  email: string;
  /** Whether the invited email already has an account (then: sign in first, AC11). */
  accountExists: boolean;
  /** The password minimum a new account for this role gets (AC2). */
  minPasswordLength: number;
  /** The signed-in viewer: the invited account, someone else, or nobody. */
  viewer: "invitee" | "other" | null;
}

interface Claimable {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  allProperties: boolean;
  /** Set on a resident invitation: the resident record the acceptance links to the account. */
  residentId: string | null;
  orgName: string;
  orgSlug: string;
  isDemo: boolean;
}

/** Why a token can't be accepted, in the order the spec names them (AC11). */
async function refuse(
  tx: Transaction,
  orgId: string,
  tokenHash: string,
  now: Date,
): Promise<never> {
  const [row] = await tx
    .select({
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
      expiresAt: invitations.expiresAt,
    })
    .from(invitations)
    .where(and(eq(invitations.orgId, orgId), eq(invitations.tokenHash, tokenHash)));
  if (!row || row.revokedAt) fail("INVITE_INVALID");
  if (row.acceptedAt) fail("INVITE_USED");
  if (row.expiresAt.getTime() <= now.getTime()) fail("INVITE_EXPIRED");
  // Pending and valid, yet not claimed: only a concurrent change can get here.
  fail("INVITE_USED");
}

/** The invitation behind `tokenHash` if it can still be accepted; otherwise the reason. */
async function pendingByToken(
  tx: Transaction,
  orgId: string,
  tokenHash: string,
  now: Date,
): Promise<Claimable> {
  const [row] = await tx
    .select({
      id: invitations.id,
      orgId: invitations.orgId,
      email: invitations.email,
      role: invitations.role,
      allProperties: invitations.allProperties,
      residentId: invitations.residentId,
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
      expiresAt: invitations.expiresAt,
      orgName: organizations.name,
      orgSlug: organizations.slug,
      isDemo: organizations.isDemo,
    })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.orgId))
    .where(and(eq(invitations.orgId, orgId), eq(invitations.tokenHash, tokenHash)));
  if (!row || row.revokedAt || row.acceptedAt || row.expiresAt.getTime() <= now.getTime()) {
    return refuse(tx, orgId, tokenHash, now);
  }
  return row;
}

async function accountExists(tx: Transaction, email: string): Promise<boolean> {
  const [row] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);
  return Boolean(row);
}

/** `/invite/[token]`: organisation and role before accepting (AC11). */
export async function readInvitation(
  token: string,
  deps: InvitationDeps = {},
  viewerUserId: string | null = null,
): Promise<InvitationPreview> {
  const parsed = parseInvitationToken(token);
  if (!parsed) fail("INVITE_INVALID");
  const { database, clock } = resolve(deps);
  const now = clock.now();
  return withTenant(
    { orgId: parsed.orgId },
    async (tx) => {
      const invitation = await pendingByToken(tx, parsed.orgId, parsed.tokenHash, now);
      let viewer: InvitationPreview["viewer"] = null;
      if (viewerUserId) {
        const [current] = await tx
          .select({ email: user.email })
          .from(user)
          .where(eq(user.id, viewerUserId));
        viewer = current?.email === invitation.email ? "invitee" : "other";
      }
      return {
        viewer,
        orgName: invitation.orgName,
        orgSlug: invitation.orgSlug,
        role: invitation.role,
        email: invitation.email,
        accountExists: await accountExists(tx, invitation.email),
        minPasswordLength: minimumPasswordLength(requiresMfa(invitation.role, invitation.isDemo)),
      };
    },
    database,
  );
}

export const acceptInvitationSchema = z.strictObject({
  token: z.string().max(200),
  name: z.string().optional(),
  password: z.string().max(1024, "Use at most 128 characters.").optional(),
});
export type AcceptInvitationInput = z.input<typeof acceptInvitationSchema>;

const newAccountSchema = z.object({
  name: z
    .string({ error: "Enter your name." })
    .trim()
    .min(1, "Enter your name.")
    .max(NAME_MAX, "Use at most 100 characters."),
  password: z.string({ error: "Choose a password." }).min(1, "Choose a password."),
});

/**
 * `acceptInvitation(token, name, password)` (doc 03 §3.3, AC11). Signed in (`userId`): the
 * account must have the invited email (`INVITE_EMAIL_MISMATCH`), and gets the membership.
 * Signed out: a new person gives a name and a password (the policy for the invited role,
 * enforced here whatever the client sends: AC2) and gets a verified account; an email that
 * already has an account must sign in first (`EMAIL_TAKEN`).
 *
 * One transaction claims the invitation with a conditional update (`accepted_at IS NULL`,
 * not revoked, not expired by the Clock), creates or updates the account, adds or reactivates
 * the membership and writes `invitation.accepted`. A concurrent acceptance waits on the row
 * lock and then finds it claimed: exactly one membership (`INVITE_USED` for the others). Any
 * refusal after the claim rolls it back, so the link stays usable.
 *
 * Attempts are counted per client address (`INVITE_ACCEPT_MAX_ATTEMPTS` per
 * `INVITE_ACCEPT_WINDOW_MINUTES`, ticket 03's database throttle) before anything else. An
 * existing account accepting owner or admin gets its sessions capped at
 * `PRIVILEGED_SESSION_HOURS` after their creation, like a privileged sign-in.
 */
export async function acceptInvitation(
  rawInput: AcceptInvitationInput,
  who: { userId: string | null; client: string },
  deps: InvitationDeps = {},
): Promise<{ orgSlug: string; newAccount: boolean; portal?: true }> {
  const input = acceptInvitationSchema.parse(rawInput);
  const { database, clock, limits, auth } = resolve(deps);
  const now = clock.now();
  const verdict = await hitThrottle(
    database,
    // One client holds a whole IPv6 /64; an IPv4-mapped address is its IPv4 (as sign-up, B1).
    addressThrottleKey("invite-accept", who.client),
    {
      max: limits.INVITE_ACCEPT_MAX_ATTEMPTS,
      windowSeconds: limits.INVITE_ACCEPT_WINDOW_MINUTES * 60,
    },
    now,
  );
  if (!verdict.allowed) {
    const minutes = Math.ceil(verdict.retryAfterSeconds / 60);
    throw new AppError(
      "RATE_LIMITED",
      `Too many tries. Please wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`,
    );
  }

  const parsed = parseInvitationToken(input.token);
  if (!parsed) fail("INVITE_INVALID");
  const tenant = { orgId: parsed.orgId };

  // A new account: check and hash the password before the transaction holds a connection
  // (hashing is slow on purpose). The policy depends on the invited role (AC2).
  let created: { userId: string; accountId: string; name: string; passwordHash: string } | null =
    null;
  if (who.userId === null) {
    const invitation = await withTenant(
      tenant,
      (tx) => pendingByToken(tx, parsed.orgId, parsed.tokenHash, now),
      database,
    );
    const fields = newAccountSchema.parse({ name: input.name, password: input.password });
    const policy = checkPassword(fields.password, requiresMfa(invitation.role, invitation.isDemo));
    if (!policy.ok) {
      throw new AppError("WEAK_PASSWORD", policy.message, { password: [policy.message] });
    }
    const context = await auth().$context;
    created = {
      userId: context.generateId({ model: "user" }) || randomUUID(),
      accountId: context.generateId({ model: "account" }) || randomUUID(),
      name: fields.name,
      passwordHash: await context.password.hash(fields.password),
    };
  }

  try {
    return await withTenant(
      tenant,
      async (tx) => {
        const invitation = await pendingByToken(tx, parsed.orgId, parsed.tokenHash, now);
        const [claimed] = await tx
          .update(invitations)
          .set({ acceptedAt: now })
          .where(
            and(
              eq(invitations.id, invitation.id),
              eq(invitations.tokenHash, parsed.tokenHash),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
              sql`${invitations.expiresAt} > ${now}`,
            ),
          )
          .returning({ id: invitations.id });
        if (!claimed) await refuse(tx, parsed.orgId, parsed.tokenHash, now);

        let userId: string;
        if (created) {
          if (await accountExists(tx, invitation.email)) fail("EMAIL_TAKEN");
          userId = created.userId;
          await tx.insert(user).values({
            id: userId,
            name: created.name,
            email: invitation.email,
            // ADR-021: the link proved control of the inbox.
            emailVerified: true,
          });
          await tx.insert(account).values({
            id: created.accountId,
            accountId: userId,
            providerId: "credential",
            userId,
            password: created.passwordHash,
          });
        } else {
          userId = who.userId!;
          const [current] = await tx
            .select({ email: user.email })
            .from(user)
            .where(eq(user.id, userId));
          if (!current || current.email !== invitation.email) fail("INVITE_EMAIL_MISMATCH");
          await tx
            .update(user)
            .set({ emailVerified: true, updatedAt: now })
            .where(eq(user.id, userId));
          // An owner or admin role caps the user's sessions (doc 02 §2.8, ticket 03 sets the cap
          // only at sign-in): the session accepting now must not stay uncapped. Never extends
          // an existing cap.
          if (isPrivilegedRole(invitation.role)) {
            await capPrivilegedSessions(tx, userId, limits.PRIVILEGED_SESSION_HOURS);
          }
        }

        // A member revoked here before is re-activated (spec edge case).
        const [membership] = await tx
          .insert(memberships)
          .values({
            orgId: invitation.orgId,
            userId,
            role: invitation.role,
            allProperties: invitation.allProperties,
            status: "active",
          })
          .onConflictDoUpdate({
            target: [memberships.orgId, memberships.userId, memberships.role],
            set: { status: "active", revokedAt: null, allProperties: invitation.allProperties },
          })
          .returning({ id: memberships.id });
        // A resident invitation also links the account to the resident record (residents
        // module, F4.3). A record already linked to another account refuses, and the claim
        // above rolls back with everything else.
        if (invitation.residentId) {
          const [linked] = await tx
            .update(residents)
            .set({ userId, updatedAt: now })
            .where(
              and(
                eq(residents.id, invitation.residentId),
                eq(residents.orgId, invitation.orgId),
                or(isNull(residents.userId), eq(residents.userId, userId)),
              ),
            )
            .returning({ id: residents.id });
          if (!linked) fail("INVITE_USED");
        }
        await recordAudit(tx, {
          orgId: invitation.orgId,
          actor: { userId, role: invitation.role },
          action: "invitation.accepted",
          entity: { type: "invitation", id: invitation.id },
          after: {
            role: invitation.role,
            membershipId: membership!.id,
            newAccount: !!created,
            ...(invitation.residentId ? { residentId: invitation.residentId } : {}),
          },
        });
        return {
          orgSlug: invitation.orgSlug,
          newAccount: Boolean(created),
          ...(invitation.role === "resident" ? { portal: true as const } : {}),
        };
      },
      database,
    );
  } catch (error) {
    // Two new-account acceptances for one email through different invitations.
    const cause = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
    if (cause?.code === "23505" && cause.constraint === "user_email_unique") fail("EMAIL_TAKEN");
    // The account already has another resident record in this organisation.
    if (cause?.code === "23505" && cause.constraint === "residents_org_user_key") {
      fail("ALREADY_MEMBER");
    }
    throw error;
  }
}
