import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { ORG_ROLES, type OrgRole } from "@/lib/roles";
import type { Database } from "../db/client";
import { memberships, organizations } from "../db/schema";
import { withUser } from "../db/tenant";
import type { Auth } from "./auth";
import type { AuthzCtx } from "./authorize";
import { mfaRequiredCondition } from "./mfa";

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
  /** Every active role the user holds in this organisation, highest first (role switcher). */
  memberships: { membershipId: string; role: OrgRole }[];
}

export type CtxResult =
  | { status: "ok"; ctx: Ctx }
  | { status: "unauthenticated" }
  | { status: "unverified" }
  | { status: "not-found" }
  /** A member who must enrol TOTP before anything else (AC6): owner/admin, platform role. */
  | { status: "mfa-required" };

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
        .where(eq(organizations.slug, orgSlug)),
    database,
  );
  if (rows.length === 0) return NOT_FOUND;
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
      membershipId: active.membershipId,
      role: active.role,
      propertyScope: active.allProperties ? "all" : active.propertyIds,
      memberships: rows.map((row) => ({ membershipId: row.membershipId, role: row.role })),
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
          membershipId: memberships.id,
        })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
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
  return {
    status: "ok",
    ctx: {
      sessionId: session.sessionId,
      userId: session.userId,
      orgId: row.orgId,
      orgSlug: row.orgSlug,
      orgName: row.orgName,
      isDemo: row.isDemo,
      membershipId: row.membershipId,
      role: "resident",
      propertyScope: [],
      memberships: [{ membershipId: row.membershipId, role: "resident" }],
    },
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
