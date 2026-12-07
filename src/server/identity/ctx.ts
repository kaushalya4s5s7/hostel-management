import "server-only";
import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { systemClock, type Clock } from "../adapters/clock";
import {
  memberships,
  organizations,
  platformRoles,
  subscriptions,
  supportAccessGrants,
} from "../db/schema";
import { DEFAULT_GRACE_DAYS, effectiveStatus, type EffectiveStatus } from "../subscriptions/status";
import { withTenant, withUser } from "../db/tenant";
import type { Auth } from "./auth";
import type { AuthzCtx } from "./authorize";
import { mfaRequiredCondition } from "./mfa";
import { portalAccessOf } from "@/lib/portal-access";

/** What getCtx needs from the Better Auth session. */
export interface SessionUser {
  sessionId: string;
  userId: string;
  /** For the user menu. */
  name: string;
  email: string;
  emailVerified: boolean;
  /** Enrolled in TOTP (AC6); read with the session's user row, so it costs no query. */
  twoFactorEnabled: boolean;
  /** The role this session acts in when the user holds several (see setActiveMembership). */
  activeMembershipId: string | null;
}

/**
 * The request context (doc 05 §5.5): who is asking, in which organisation, in which role, over
 * which properties. Built by getCtx() from the session and the URL's organisation slug; passed
 * to authorize() and to withTenant() (it carries `orgId`).
 */
export interface Ctx extends AuthzCtx {
  sessionId: string;
  orgSlug: string;
  orgName: string;
  isDemo: boolean;
  /** Effective subscription status at request time (F17.3); read_only/closed refuse writes. */
  subscriptionStatus: EffectiveStatus;
  /** When the current phase ends (trial or period end; end of grace), for the banner. */
  subscriptionEndsAt: Date | null;
  /** When writes stop, for the banner. */
  subscriptionReadOnlyFrom: Date | null;
  /** Set while the organisation is closed (subscriptions part 2): when, and when its data is purged. */
  closedAt: Date | null;
  purgeAfter: Date | null;
  /** Set while a platform operator acts under a support access grant (read-only, F17.3). */
  support?: { until: Date; grantId: string };
  /** Every active role the user holds in this organisation, highest first (role switcher). */
  memberships: { membershipId: string; role: OrgRole }[];
  /**
   * The resident portal's access phase (ADR-029); set only by `resolvePortalCtx`. For a former
   * or ended resident, the exit date and the first day without access (`YYYY-MM-DD`), and the
   * property of their last ended stay.
   */
  portalAccess?: "current" | "former" | "ended";
  portalExitDate?: string;
  portalAccessUntil?: string;
  portalPropertyId?: string;
}

export type CtxResult =
  | { status: "ok"; ctx: Ctx }
  | { status: "unauthenticated" }
  | { status: "unverified" }
  | { status: "not-found" }
  /** A member who must enrol TOTP before anything else (AC6): owner/admin, platform role. */
  | { status: "mfa-required" };

/** What building a context needs besides the database: "now" and the grace period. */
export interface CtxDeps {
  clock?: Clock;
  graceDays?: number;
}

const SUBSCRIPTION_COLUMNS = {
  subscriptionStored: subscriptions.status,
  subscriptionTrialEndsAt: subscriptions.trialEndsAt,
  subscriptionPeriodEnd: subscriptions.currentPeriodEnd,
  subscriptionClosedAt: subscriptions.closedAt,
  subscriptionPurgeAfter: subscriptions.purgeAfter,
};

/** Fails closed: an organisation without a subscription row reads as read-only. */
function subscriptionOf(
  row: {
    subscriptionStored: "trialing" | "active" | "read_only" | "closed" | null;
    subscriptionTrialEndsAt: Date | null;
    subscriptionPeriodEnd: Date | null;
    subscriptionClosedAt: Date | null;
    subscriptionPurgeAfter: Date | null;
  },
  deps: CtxDeps,
) {
  const detail = row.subscriptionStored
    ? effectiveStatus(
        {
          status: row.subscriptionStored,
          trialEndsAt: row.subscriptionTrialEndsAt,
          currentPeriodEnd: row.subscriptionPeriodEnd,
        },
        (deps.clock ?? systemClock).now(),
        deps.graceDays ?? DEFAULT_GRACE_DAYS,
      )
    : ({ status: "read_only", endsAt: null, readOnlyFrom: null } as const);
  return {
    subscriptionStatus: detail.status,
    subscriptionEndsAt: detail.endsAt,
    subscriptionReadOnlyFrom: detail.readOnlyFrom,
    closedAt: row.subscriptionClosedAt,
    purgeAfter: row.subscriptionPurgeAfter,
  };
}

const NOT_FOUND = { status: "not-found" } as const;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SLUG_MAX = 64;

function rank(role: OrgRole): number {
  return ORG_ROLES.indexOf(role);
}

/**
 * Session → user → organisation from the slug → active membership and role → property scope
 * (doc 04 §4.4 step 2, AC8). One indexed query (organisation by slug ⋈ the user's active
 * memberships ⋈ their property scope, plus whether their roles anywhere make TOTP mandatory),
 * read through withUser() so RLS admits only the user's own membership rows (ADR-005
 * amendment). An organisation the user isn't an active member of gives exactly the same answer
 * as one that doesn't exist; a member who must enrol TOTP and hasn't gets `mfa-required` (AC6).
 */
export async function resolveCtx(
  database: Database,
  session: SessionUser | null,
  orgSlug: string,
  deps: CtxDeps = {},
): Promise<CtxResult> {
  if (!session) return { status: "unauthenticated" };
  if (!session.emailVerified) return { status: "unverified" };
  if (orgSlug.length > SLUG_MAX || !SLUG.test(orgSlug)) return NOT_FOUND;

  const rows = await withUser(
    session.userId,
    (tx) =>
      tx
        .select({
          orgId: organizations.id,
          orgName: organizations.name,
          isDemo: organizations.isDemo,
          ...SUBSCRIPTION_COLUMNS,
          membershipId: memberships.id,
          role: memberships.role,
          allProperties: memberships.allProperties,
          mfaRequired: mfaRequiredCondition(tx, session.userId),
          propertyIds: sql<string[]>`coalesce((
            select array_agg(mp.property_id::text order by mp.property_id)
              from membership_properties mp
             where mp.membership_id = ${memberships.id}), '{}')`,
        })
        .from(organizations)
        .innerJoin(
          memberships,
          and(
            eq(memberships.orgId, organizations.id),
            // Layer 1 says it too, although RLS admits only this user's rows here.
            eq(memberships.userId, session.userId),
            eq(memberships.status, "active"),
            // Residents work under /portal (AC16): to the staff context a resident-only
            // member is a non-member, and a resident role is never the active one here.
            ne(memberships.role, "resident"),
          ),
        )
        .leftJoin(subscriptions, eq(subscriptions.orgId, organizations.id))
        .where(eq(organizations.slug, orgSlug)),
    database,
  );
  if (rows.length === 0)
    return (await resolveSupportCtx(database, session, orgSlug, deps)) ?? NOT_FOUND;
  // A closed organisation admits only its owners (subscriptions part 2): to every other member
  // it is as unknown as an unknown slug. Their memberships are untouched, so reopening
  // restores them; their sessions may serve other organisations, so access is decided here,
  // per request.
  if (rows[0]!.subscriptionStored === "closed") {
    const owners = rows.filter((row) => row.role === "owner");
    if (owners.length === 0) return NOT_FOUND;
    rows.splice(0, rows.length, ...owners);
  }
  // Membership first, so a non-member's answer stays the 404 of an unknown slug (AC8).
  if (!session.twoFactorEnabled && rows[0]!.mfaRequired) return { status: "mfa-required" };

  rows.sort((a, b) => rank(a.role) - rank(b.role));
  const active = rows.find((row) => row.membershipId === session.activeMembershipId) ?? rows[0]!;
  return {
    status: "ok",
    ctx: {
      sessionId: session.sessionId,
      userId: session.userId,
      orgId: active.orgId,
      orgSlug,
      orgName: active.orgName,
      isDemo: active.isDemo,
      ...subscriptionOf(active, deps),
      membershipId: active.membershipId,
      role: active.role,
      propertyScope: active.allProperties ? "all" : active.propertyIds,
      memberships: rows.map((row) => ({ membershipId: row.membershipId, role: row.role })),
    },
  };
}

/**
 * A platform operator with an active, unexpired, unrevoked grant from the organisation's owner
 * (F17.3): a read-only support context. Anyone else (no platform role, no grant, expired,
 * revoked) is a non-member: null, which the caller answers with the same 404.
 */
async function resolveSupportCtx(
  database: Database,
  session: SessionUser,
  orgSlug: string,
  deps: CtxDeps,
): Promise<CtxResult | null> {
  const now = (deps.clock ?? systemClock).now();
  const [row] = await withUser(
    session.userId,
    (tx) =>
      tx
        .select({
          orgId: organizations.id,
          orgName: organizations.name,
          isDemo: organizations.isDemo,
          ...SUBSCRIPTION_COLUMNS,
          grantId: supportAccessGrants.id,
          until: supportAccessGrants.expiresAt,
          hasPlatformRole: sql<boolean>`exists (select 1 from ${platformRoles}
            where ${platformRoles.userId} = ${session.userId})`,
        })
        .from(organizations)
        .innerJoin(
          supportAccessGrants,
          and(
            eq(supportAccessGrants.orgId, organizations.id),
            eq(supportAccessGrants.operatorUserId, session.userId),
            isNull(supportAccessGrants.revokedAt),
            gt(supportAccessGrants.expiresAt, now),
          ),
        )
        .leftJoin(subscriptions, eq(subscriptions.orgId, organizations.id))
        .where(eq(organizations.slug, orgSlug)),
    database,
  );
  if (!row || !row.hasPlatformRole) return null;
  // Defence in depth: closure revokes every grant, and a closed organisation is never opened
  // to an operator (subscriptions part 2). An operator isn't a member, so the subscription row
  // isn't visible to this query (own-row policy): it is read in the organisation's own tenant.
  const [closure] = await withTenant(
    { orgId: row.orgId },
    (tx) =>
      tx
        .select({ status: subscriptions.status })
        .from(subscriptions)
        .where(eq(subscriptions.orgId, row.orgId)),
    database,
  );
  if (closure?.status === "closed") return null;
  if (!session.twoFactorEnabled) return { status: "mfa-required" };
  return {
    status: "ok",
    ctx: {
      sessionId: session.sessionId,
      userId: session.userId,
      orgId: row.orgId,
      orgSlug,
      orgName: row.orgName,
      isDemo: row.isDemo,
      ...subscriptionOf(row, deps),
      // The permission matrix is never consulted for a support context: authorize() admits
      // only SUPPORT_VIEW_PERMISSIONS. Admin gives "all properties" scope for reading.
      membershipId: row.grantId,
      role: "admin",
      propertyScope: "all",
      support: { until: row.until, grantId: row.grantId },
      memberships: [],
    },
  };
}

/**
 * The resident portal's context (doc 03 §3.1: the organisation comes from the resident's
 * membership, not the URL). One indexed query, read through withUser(). A resident of several
 * organisations gets the first by name until the portal has a picker (not in Phase 1's
 * onboarding, feature 3). A resident's own records ignore property scope, so the scope is empty.
 */
export async function resolvePortalCtx(
  database: Database,
  session: SessionUser | null,
  deps: CtxDeps = {},
): Promise<CtxResult> {
  if (!session) return { status: "unauthenticated" };
  if (!session.emailVerified) return { status: "unverified" };

  const [row] = await withUser(
    session.userId,
    (tx) =>
      tx
        .select({
          orgId: organizations.id,
          orgSlug: organizations.slug,
          orgName: organizations.name,
          isDemo: organizations.isDemo,
          ...SUBSCRIPTION_COLUMNS,
          membershipId: memberships.id,
        })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .leftJoin(subscriptions, eq(subscriptions.orgId, memberships.orgId))
        .where(
          and(
            eq(memberships.userId, session.userId),
            eq(memberships.status, "active"),
            eq(memberships.role, "resident"),
          ),
        )
        .orderBy(asc(organizations.name), asc(organizations.id))
        .limit(1),
    database,
  );
  if (!row) return NOT_FOUND;
  const phase = await loadPortalPhase(database, row.orgId, session.userId, deps);
  return {
    status: "ok",
    ctx: {
      sessionId: session.sessionId,
      userId: session.userId,
      orgId: row.orgId,
      orgSlug: row.orgSlug,
      orgName: row.orgName,
      isDemo: row.isDemo,
      ...subscriptionOf(row, deps),
      membershipId: row.membershipId,
      role: "resident",
      propertyScope: [],
      memberships: [{ membershipId: row.membershipId, role: "resident" }],
      ...phase,
    },
  };
}

/**
 * The resident's portal access phase (F15.2, ADR-029): their status and last ended stay, read in
 * the organisation's own tenant (one query; residents and stays are tenant tables). Only a
 * checked-out resident needs the stay; a membership without a linked record is `current`.
 */
async function loadPortalPhase(
  database: Database,
  orgId: string,
  userId: string,
  deps: CtxDeps,
): Promise<{
  portalAccess: "current" | "former" | "ended";
  portalExitDate?: string;
  portalAccessUntil?: string;
  portalPropertyId?: string;
}> {
  const [row] = await withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<{
          status: "prospect" | "active" | "notice" | "checked_out";
          exit_date: string | null;
          property_id: string | null;
          retention_days: number | null;
          timezone: string | null;
        }>(sql`select r.status, last_stay.exit_date, last_stay.property_id,
                      last_stay.retention_days, last_stay.timezone
                 from residents r
                 left join lateral (
                   select upper(s.period)::text as exit_date, s.property_id::text as property_id,
                          p.checkout_retention_days as retention_days, p.timezone
                     from stays s
                     join properties p on p.id = s.property_id and p.org_id = s.org_id
                    where s.org_id = r.org_id and s.resident_id = r.id and s.kind = 'stay'
                      and s.status = 'ended' and upper(s.period) is not null
                    order by upper(s.period) desc, s.created_at desc
                    limit 1) last_stay on r.status = 'checked_out'
                where r.org_id = ${orgId}::uuid and r.user_id = ${userId}
                limit 1`)
      ).rows,
    database,
  );
  if (!row) return { portalAccess: "current" };
  const result = portalAccessOf({
    status: row.status,
    lastExitDate: row.exit_date,
    retentionDays: row.retention_days,
    timezone: row.timezone,
    now: (deps.clock ?? systemClock).now(),
  });
  return {
    portalAccess: result.access,
    ...(result.exitDate ? { portalExitDate: result.exitDate } : {}),
    ...(result.accessUntil ? { portalAccessUntil: result.accessUntil } : {}),
    ...(row.property_id ? { portalPropertyId: row.property_id } : {}),
  };
}

/** The signed-in user of a request, from Better Auth (one query: session ⋈ user). */
export async function sessionUser(auth: Auth, headers: Headers): Promise<SessionUser | null> {
  const current = await auth.api.getSession({ headers });
  if (!current) return null;
  return {
    sessionId: current.session.id,
    userId: current.user.id,
    name: current.user.name,
    email: current.user.email,
    emailVerified: current.user.emailVerified,
    twoFactorEnabled: current.user.twoFactorEnabled === true,
    activeMembershipId: current.session.activeMembershipId ?? null,
  };
}

/** getCtx() without the Next.js parts: Better Auth session, then resolveCtx(). */
export async function loadCtx(
  deps: { auth: Auth; database: Database; headers: Headers },
  orgSlug: string,
): Promise<CtxResult> {
  return resolveCtx(deps.database, await sessionUser(deps.auth, deps.headers), orgSlug);
}
