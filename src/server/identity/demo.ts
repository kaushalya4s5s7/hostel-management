import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq, exists, ne, not, sql } from "drizzle-orm";
import { ORG_ROLES, ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import { recordAudit } from "../audit/record";
import type { Database } from "../db/client";
import { account, memberships, organizations, platformRoles, twoFactor, user } from "../db/schema";
import { withTenant, withUser, type Transaction } from "../db/tenant";
import { ensureDemoSubscription } from "../subscriptions/service";

/**
 * The demo organisation (ADR-017, ADR-021, spec "Demo", AC18): "Demo Hostels" (`is_demo`) with
 * one account per role, which the sign-in page offers one-click access to when DEMO_MODE=true.
 *
 * The demo is a tenant like any other: its rows carry its `org_id` and sit behind the same RLS
 * policies; demo accounts reach nothing outside it. What makes it safe to share is that a demo
 * account can't change the credentials everyone uses: its password is random and never shown
 * (no one signs in with it), and the auth hooks refuse password, two-step sign-in, profile and
 * other-session changes for it (`isDemoAccount`, auth.ts). The seed puts everything back.
 */

export const DEMO_ORG_NAME = "Demo Hostels";
export const DEMO_ORG_SLUG = "demo-hostels";
/** RFC 2606 reserved domain: no mail to a demo account can reach a real inbox. */
export const DEMO_EMAIL_DOMAIN = "demo-hostels.example";
/** One account per role, in the order the sign-in page offers them. */
export const DEMO_ROLES: readonly OrgRole[] = ORG_ROLES;

export function demoEmail(role: OrgRole, domain = DEMO_EMAIL_DOMAIN): string {
  return `${role}@${domain}`;
}

/** Where the demo lives; tests seed under their own slug and domain. */
export interface DemoSite {
  name: string;
  slug: string;
  emailDomain: string;
}

export const DEMO_SITE: DemoSite = {
  name: DEMO_ORG_NAME,
  slug: DEMO_ORG_SLUG,
  emailDomain: DEMO_EMAIL_DOMAIN,
};

export class DemoSeedError extends Error {
  override name = "DemoSeedError";
}

export interface DemoSeedResult {
  orgId: string;
  slug: string;
  organizationCreated: boolean;
  accounts: { role: OrgRole; email: string; userId: string; created: boolean }[];
}

/**
 * True when every membership the user has (active or revoked) is in a demo organisation, and
 * there is at least one (ADR-021: "accounts whose only memberships are in an is_demo
 * organisation"). Revoked rows count, so revoking a demo account's membership doesn't turn it
 * into an ordinary account that could then change the shared password. Read through withUser,
 * the user's own rows only (no RLS bypass).
 */
export function demoAccountCondition(tx: Transaction, userId: string) {
  const ownIn = (demo: boolean) =>
    exists(
      tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(and(eq(memberships.userId, userId), eq(organizations.isDemo, demo))),
    );
  return and(ownIn(true), not(ownIn(false)))!;
}

/** Whether `userId` is a demo account (see `demoAccountCondition`). One query. */
export async function isDemoAccount(database: Database, userId: string): Promise<boolean> {
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({ demo: demoAccountCondition(tx, userId) })
        .from(user)
        .where(eq(user.id, userId)),
    database,
  );
  return Boolean(row?.demo);
}

/** Whether the account with this (normalised) email is a demo account; false when none. */
export async function isDemoEmail(database: Database, email: string): Promise<boolean> {
  const [row] = await database
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  return row ? isDemoAccount(database, row.id) : false;
}

/**
 * The account "Try the demo as <role>" signs in as, or null. Every condition is checked, so the
 * one-click sign-in can never open anything but a demo account in its usual state: the seeded
 * email, verified, no two-step sign-in (the click skips the password, so it must never skip a
 * second factor), no platform role, an active membership with that role in the demo
 * organisation, and no membership anywhere else.
 */
export async function findDemoAccount(
  database: Database,
  role: OrgRole,
  site: DemoSite = DEMO_SITE,
): Promise<{ userId: string } | null> {
  const [candidate] = await database
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.email, demoEmail(role, site.emailDomain)),
        eq(user.emailVerified, true),
        not(sql`coalesce(${user.twoFactorEnabled}, false)`),
        not(
          exists(
            database
              .select({ userId: platformRoles.userId })
              .from(platformRoles)
              .where(eq(platformRoles.userId, user.id)),
          ),
        ),
      ),
    )
    .limit(1);
  if (!candidate) return null;
  const userId = candidate.id;
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({
          ok: and(
            demoAccountCondition(tx, userId),
            exists(
              tx
                .select({ id: memberships.id })
                .from(memberships)
                .innerJoin(organizations, eq(organizations.id, memberships.orgId))
                .where(
                  and(
                    eq(memberships.userId, userId),
                    eq(memberships.role, role),
                    eq(memberships.status, "active"),
                    eq(organizations.slug, site.slug),
                    eq(organizations.isDemo, true),
                  ),
                ),
            ),
          )!,
        })
        .from(user)
        .where(eq(user.id, userId)),
    database,
  );
  return row?.ok ? { userId } : null;
}

/** A password nobody knows: 32 random bytes, hashed, the plain text dropped at once. */
async function unusablePasswordHash(): Promise<string> {
  return hashPassword(randomBytes(32).toString("base64url"));
}

/**
 * Creates the demo organisation and its six accounts, or puts them back (`pnpm db:seed-demo`,
 * idempotent, AC18): one organisation, one verified account per role with one active
 * membership in that role (other roles a visitor gave it are revoked), a fresh random password,
 * two-step sign-in off. Runs as the app (app_rw) under RLS, in one `withTenant` transaction of
 * the demo organisation, audited as `demo.seeded` by the system (plus `organization.created`
 * the first time).
 *
 * Refuses (DemoSeedError) to touch an organisation with the demo slug that isn't a demo, or an
 * account with a demo email that belongs to a real organisation.
 */
export async function seedDemo(
  database: Database,
  site: DemoSite = DEMO_SITE,
): Promise<DemoSeedResult> {
  const [existing] = await database
    .select({ id: organizations.id, isDemo: organizations.isDemo })
    .from(organizations)
    .where(eq(organizations.slug, site.slug))
    .limit(1);
  if (existing && !existing.isDemo) {
    throw new DemoSeedError(
      `The organisation "${site.slug}" exists and is not a demo organisation; nothing changed.`,
    );
  }

  // Read before the transaction: withUser and withTenant don't nest.
  const known = new Map<OrgRole, string>();
  for (const role of DEMO_ROLES) {
    const email = demoEmail(role, site.emailDomain);
    const [row] = await database.select({ id: user.id }).from(user).where(eq(user.email, email));
    if (!row) continue;
    if (await belongsToRealOrganization(database, row.id)) {
      throw new DemoSeedError(
        `The account ${email} belongs to an organisation that is not a demo; nothing changed.`,
      );
    }
    known.set(role, row.id);
  }

  const hashes = new Map<OrgRole, string>();
  for (const role of DEMO_ROLES) hashes.set(role, await unusablePasswordHash());

  const orgId = existing?.id ?? randomUUID();
  return withTenant(
    { orgId },
    async (tx) => {
      if (!existing) {
        await tx
          .insert(organizations)
          .values({ id: orgId, name: site.name, slug: site.slug, isDemo: true });
        await recordAudit(tx, {
          orgId,
          actor: null,
          action: "organization.created",
          entity: { type: "organization", id: orgId },
          after: { name: site.name, slug: site.slug, demo: true },
        });
      }

      // F17.1: the demo organisation is active on Business, whatever a visitor did to it.
      await ensureDemoSubscription(tx, orgId);

      const accounts: DemoSeedResult["accounts"] = [];
      for (const role of DEMO_ROLES) {
        const email = demoEmail(role, site.emailDomain);
        const password = hashes.get(role)!;
        let userId = known.get(role);
        const created = !userId;
        if (!userId) {
          userId = randomUUID();
          await tx.insert(user).values({
            id: userId,
            name: `Demo ${ORG_ROLE_LABELS[role]}`,
            email,
            emailVerified: true,
          });
          await tx.insert(account).values({
            id: randomUUID(),
            accountId: userId,
            providerId: "credential",
            userId,
            password,
          });
        } else {
          await restoreAccount(tx, userId, role, password);
        }
        await restoreMembership(tx, orgId, userId, role);
        accounts.push({ role, email, userId, created });
      }

      await recordAudit(tx, {
        orgId,
        actor: null,
        action: "demo.seeded",
        entity: { type: "organization", id: orgId },
        after: { accounts: accounts.map(({ role, email }) => ({ role, email })) },
      });
      return { orgId, slug: site.slug, organizationCreated: !existing, accounts };
    },
    database,
  );
}

async function belongsToRealOrganization(database: Database, userId: string): Promise<boolean> {
  const [row] = await withUser(
    userId,
    (tx) =>
      tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(and(eq(memberships.userId, userId), eq(organizations.isDemo, false)))
        .limit(1),
    database,
  );
  return Boolean(row);
}

/** Name, verified email, a fresh unusable password, two-step sign-in off. */
async function restoreAccount(
  tx: Transaction,
  userId: string,
  role: OrgRole,
  password: string,
): Promise<void> {
  await tx
    .update(user)
    .set({
      name: `Demo ${ORG_ROLE_LABELS[role]}`,
      emailVerified: true,
      twoFactorEnabled: false,
      updatedAt: new Date(),
    })
    .where(eq(user.id, userId));
  await tx.delete(twoFactor).where(eq(twoFactor.userId, userId));
  const updated = await tx
    .update(account)
    .set({ password, updatedAt: new Date() })
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
    .returning({ id: account.id });
  if (updated.length === 0) {
    await tx.insert(account).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password,
    });
  }
}

/** Exactly one active membership in the demo organisation, in the account's own role. */
async function restoreMembership(
  tx: Transaction,
  orgId: string,
  userId: string,
  role: OrgRole,
): Promise<void> {
  await tx
    .insert(memberships)
    .values({ orgId, userId, role, allProperties: true, status: "active" })
    .onConflictDoUpdate({
      target: [memberships.orgId, memberships.userId, memberships.role],
      set: { status: "active", revokedAt: null, allProperties: true },
    });
  await tx
    .update(memberships)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, userId),
        ne(memberships.role, role),
        eq(memberships.status, "active"),
      ),
    );
}
