import "server-only";
import { and, eq, inArray, like, lte, sql } from "drizzle-orm";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { systemClock, type Clock } from "../adapters/clock";
import { seedDemoStays } from "../allocation/demo";
import { recordAudit } from "../audit/record";
import { seedDemoBilling } from "../billing/demo";
import { seedDemoCommunications } from "../communications/demo";
import type { Pool } from "pg";
import { db, pool, type Database } from "../db/client";
import {
  capturedMail,
  memberships,
  organizations,
  session,
  subscriptions,
  user,
} from "../db/schema";
import { withTenant } from "../db/tenant";
import { seedDemoReports } from "../expenses/demo";
import type { FileStorage } from "../files";
import {
  DEMO_ROLES,
  DEMO_SITE,
  DemoSeedError,
  demoEmail,
  seedDemo,
  type DemoSeedResult,
  type DemoSite,
} from "../identity/demo";
import { seedDemoImports } from "../imports/demo";
import { seedDemoMaintenance } from "../maintenance/demo";
import { seedDemoPayments } from "../payments/demo";
import { purgeRetiredDemo, RETIRED_DEMO_SLUG_PREFIX } from "../platform/purge";
import { seedDemoPortal, seedDemoResidents } from "../residents/demo";
import { seedDemoCheckout } from "../settlement/demo";

/*
 * The demo as a whole (release AC7, ADR-017): the one sequence that seeds every feature's demo
 * data, and the nightly reset that puts the demo back by rotation. Ledger, invoice and audit
 * rows are never deleted (invariants 2, 3, 6), so a reset does not clean the demo organisation:
 * it retires it under another slug and seeds a fresh one under the demo slug.
 *
 * This module may depend on every module's `demo.ts`; nothing depends on it but the reset
 * route and the two scripts (`.dependency-cruiser.cjs`).
 */

/**
 * Arbitrary constant: the class of the advisory lock every demo seed and reset takes. The lock
 * is `(class, hashtext(slug))`: one per demo site, so only work on the same site waits.
 */
const DEMO_LOCK_CLASS = 481_723;
const LOCK_POLL_MS = 500;

export interface DemoSeedSummary extends DemoSeedResult {
  /** One line per step, for the script to print. */
  lines: string[];
}

/**
 * Every feature's demo seed, in order (the sequence of `pnpm db:seed-demo`). Idempotent: each
 * seed leaves what exists alone. Callers hold the demo lock.
 */
export async function seedDemoAll(
  database: Database,
  site: DemoSite = DEMO_SITE,
  options: { clock?: Clock; storage?: FileStorage } = {},
): Promise<DemoSeedSummary> {
  const clock = options.clock ?? systemClock;
  const files = options.storage ? { storage: options.storage } : {};
  const result = await seedDemo(database, site);
  const lines: string[] = [];
  const account = (role: string) => result.accounts.find((entry) => entry.role === role);
  const resident = account("resident");
  if (resident) {
    // The demo property, its beds and residents (spec residents): left alone when they exist.
    const extra = await seedDemoResidents(database, {
      orgId: result.orgId,
      residentUserId: resident.userId,
      residentEmail: resident.email,
      emailDomain: site.emailDomain,
    });
    lines.push(
      `property ${extra.propertyCreated ? "created" : "kept"}, ${extra.residentsCreated} residents added`,
    );
    // Holds, expected arrivals and stays on that property (allocation-and-check-in AC18).
    const allocation = await seedDemoStays(database, { orgId: result.orgId }, clock);
    lines.push(`${allocation.staysCreated} stays and holds added`);
    // billing: three runs through the real engine, with a credit, an adjustment, a pending
    // correction and a late fee, once.
    const billing = await seedDemoBilling(database, { orgId: result.orgId }, clock);
    lines.push(`${billing.runsCreated} billing runs and ${billing.invoicesIssued} invoices added`);
    // payments-and-ledger: cash, UPI, an advance, an online payment with its settlement, a
    // reversal and a pending claim, once.
    const payments = await seedDemoPayments(
      database,
      { orgId: result.orgId, residentUserId: resident.userId },
      clock,
      files,
    );
    lines.push(`${payments.paymentsCreated} payments added`);
  }
  // maintenance: tickets in every status and three tasks, once.
  const maintenance = account("maintenance");
  const warden = account("warden");
  if (resident && maintenance && warden) {
    const work = await seedDemoMaintenance(database, {
      orgId: result.orgId,
      maintenanceUserId: maintenance.userId,
      wardenUserId: warden.userId,
      residentUserId: resident.userId,
    });
    lines.push(`${work.ticketsCreated} tickets and ${work.tasksCreated} tasks added`);
  }
  // communications: three announcements, notifications and the delivery log, once.
  const announcements = await seedDemoCommunications(database, {
    orgId: result.orgId,
    accounts: result.accounts,
  });
  lines.push(`${announcements.announcementsCreated} announcements added`);
  // dashboard-and-reports: about ten expenses over the last two months, once.
  const owner = account("owner");
  if (owner) {
    const spending = await seedDemoReports(
      database,
      { orgId: result.orgId, recordedByUserId: owner.userId },
      clock,
      options.storage,
    );
    lines.push(`${spending.expensesCreated} expenses added`);
  }
  // bulk-import: a committed residents batch and a validated inventory batch, once.
  const imports = await seedDemoImports(database, { orgId: result.orgId });
  lines.push(`${imports.batchesCreated} import batches added`);
  // resident-portal: property office contacts and one former resident, once.
  const portal = await seedDemoPortal(database, { orgId: result.orgId }, clock.now());
  lines.push(`${portal.formerCreated} former resident added`);
  // checkout-and-settlement: an active notice, a settlement waiting for approval and a refunded
  // one, through the real services, once.
  if (resident) {
    const checkout = await seedDemoCheckout(
      database,
      { orgId: result.orgId, accounts: result.accounts, residentUserId: resident.userId },
      clock,
      files,
    );
    lines.push(
      `${checkout.noticesCreated} notices and ${checkout.settlementsCreated} settlements added`,
    );
  }
  return { ...result, lines };
}

/**
 * Runs `work` while holding the demo lock on a connection of its own, so a deploy's seed and a
 * reset never run the same steps at once. `wait: false` gives up at once when another holder has
 * it (returns `null`); `wait: true` polls until `timeoutMs`.
 */
export async function withDemoLock<T>(
  connections: Pool,
  work: () => Promise<T>,
  options: { wait: boolean; timeoutMs?: number; slug?: string } = { wait: false },
): Promise<T | null> {
  const slug = options.slug ?? DEMO_SITE.slug;
  const client = await connections.connect();
  try {
    const deadline = Date.now() + (options.timeoutMs ?? 120_000);
    for (;;) {
      const { rows } = await client.query<{ ok: boolean }>(
        "select pg_try_advisory_lock($1, hashtext($2)) as ok",
        [DEMO_LOCK_CLASS, slug],
      );
      if (rows[0]?.ok) break;
      if (!options.wait || Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
    try {
      return await work();
    } finally {
      await client.query("select pg_advisory_unlock($1, hashtext($2))", [DEMO_LOCK_CLASS, slug]);
    }
  } finally {
    client.release();
  }
}

export interface DemoResetDeps {
  /** For tests: the database and the pool the lock's own connection comes from. */
  database?: Database;
  connections?: Pool;
  clock?: Clock;
  storage?: FileStorage;
  /** Days a retired demo organisation is kept before it is purged (`DEMO_RETIRED_KEEP_DAYS`). */
  keepDays: number;
  site?: DemoSite;
  /**
   * Rotate even when the demo was already reset today (review-round-1 AC3): the live end-to-end
   * suite ends with this, so its records never stay in the shared demo.
   */
  force?: boolean;
}

export interface DemoResetResult {
  /** The demo organisation after the reset; null when another reset was running. */
  orgId: string | null;
  slug: string;
  /** The organisation this reset retired; null when it did nothing or only seeded. */
  retiredOrgId: string | null;
  /** Retired demo organisations purged because they were older than the keep days. */
  purgedOrgIds: string[];
}

const DAY_MS = 86_400_000;

/**
 * The nightly demo reset (release AC7). Under the demo lock:
 * 1. if the demo organisation was already rotated today (a retry), nothing is retired, unless
 *    `force` is set: then it is retired again under a slug that also carries the time;
 * 2. otherwise it is retired: slug `demo-hostels-retired-<YYYYMMDD>`, memberships revoked,
 *    subscription closed, audited `demo.retired`, in one transaction;
 * 3. every demo account's sessions are ended and demo mail captured so far is deleted;
 * 4. a fresh demo organisation is seeded under the demo slug (`seedDemoAll`);
 * 5. retired demo organisations past their keep days are purged; the live one never is.
 *
 * Retire and seed are separate steps: a seed that fails leaves the demo slug free and the next
 * attempt seeds it. Throws `DemoSeedError` when the demo slug belongs to a real organisation.
 */
export async function resetDemo(deps: DemoResetDeps): Promise<DemoResetResult> {
  const clock = deps.clock ?? systemClock;
  const site = deps.site ?? DEMO_SITE;
  const database = deps.database ?? db();
  const done = await withDemoLock(
    deps.connections ?? pool(),
    async () => {
      const now = clock.now();
      const today = propertyDate(now, DEFAULT_TIME_ZONE);
      const retiredSlug = `${retiredPrefix(site)}${today.replaceAll("-", "")}`;

      const [live] = await database
        .select({
          id: organizations.id,
          isDemo: organizations.isDemo,
          createdAt: organizations.createdAt,
        })
        .from(organizations)
        .where(eq(organizations.slug, site.slug));
      if (live && !live.isDemo) {
        throw new DemoSeedError(
          `The organisation "${site.slug}" exists and is not a demo organisation; nothing changed.`,
        );
      }
      const [rotatedToday] = await database
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.slug, retiredSlug));
      // Seeded after today's 00:00 (property time): a second call the same day does nothing.
      const seededToday =
        live !== undefined &&
        (rotatedToday !== undefined || propertyDate(live.createdAt, DEFAULT_TIME_ZONE) >= today);

      // A forced reset rotates again the same day: its retired slug also carries the time.
      const skip = seededToday && !deps.force;
      const slugNow = seededToday
        ? `${retiredSlug}-${now.toISOString().slice(11, 23).replace(/[:.]/g, "")}`
        : retiredSlug;

      let retiredOrgId: string | null = null;
      if (live && !skip) {
        await retire(database, live.id, slugNow, now, deps.keepDays);
        retiredOrgId = live.id;
      }
      if (!skip) {
        await endDemoSessionsAndMail(database, site);
      }
      const seeded = skip
        ? { orgId: live.id }
        : await seedDemoAll(database, site, {
            clock,
            ...(deps.storage ? { storage: deps.storage } : {}),
          });
      const purgedOrgIds = await purgeOldRetired(database, site, now, deps);
      return { orgId: seeded.orgId, slug: site.slug, retiredOrgId, purgedOrgIds };
    },
    { wait: false, slug: site.slug },
  );
  return done ?? { orgId: null, slug: site.slug, retiredOrgId: null, purgedOrgIds: [] };
}

/** The retired slug prefix of a site: the live demo's is `RETIRED_DEMO_SLUG_PREFIX`. */
function retiredPrefix(site: DemoSite): string {
  return site.slug === DEMO_SITE.slug ? RETIRED_DEMO_SLUG_PREFIX : `${site.slug}-retired-`;
}

async function retire(
  database: Database,
  orgId: string,
  retiredSlug: string,
  now: Date,
  keepDays: number,
): Promise<void> {
  await withTenant(
    { orgId },
    async (tx) => {
      // `organizations` is global (no RLS): updated by id. The new slug frees the demo slug.
      await tx.update(organizations).set({ slug: retiredSlug }).where(eq(organizations.id, orgId));
      const revoked = await tx
        .update(memberships)
        .set({ status: "revoked", revokedAt: now })
        .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active")))
        .returning({ id: memberships.id });
      // Closed: the job runner and every page skip it; purged after the keep days.
      await tx
        .update(subscriptions)
        .set({
          status: "closed",
          closedAt: now,
          purgeAfter: new Date(now.getTime() + keepDays * DAY_MS),
          statusBeforeClosure: "active",
          trialEndsAt: null,
          updatedAt: now,
        })
        .where(eq(subscriptions.orgId, orgId));
      await recordAudit(tx, {
        orgId,
        actor: null,
        action: "demo.retired",
        entity: { type: "organization", id: orgId },
        after: { slug: retiredSlug, membershipsRevoked: revoked.length },
      });
    },
    database,
  );
}

/** Ends every session of the site's demo accounts and deletes the demo mail captured so far. */
async function endDemoSessionsAndMail(database: Database, site: DemoSite): Promise<void> {
  const emails = DEMO_ROLES.map((role) => demoEmail(role, site.emailDomain));
  const accounts = await database
    .select({ id: user.id })
    .from(user)
    .where(inArray(user.email, emails));
  if (accounts.length > 0) {
    await database.delete(session).where(
      inArray(
        session.userId,
        accounts.map((account) => account.id),
      ),
    );
  }
  await database
    .delete(capturedMail)
    .where(
      and(
        like(capturedMail.recipient, `%@${site.emailDomain}`),
        lte(capturedMail.createdAt, sql`now()`),
      ),
    );
}

/** Purges the site's retired demo organisations whose keep days have ended. */
async function purgeOldRetired(
  database: Database,
  site: DemoSite,
  now: Date,
  deps: DemoResetDeps,
): Promise<string[]> {
  const prefix = retiredPrefix(site);
  const retired = await database
    .select({ id: organizations.id })
    .from(organizations)
    .where(and(eq(organizations.isDemo, true), like(organizations.slug, `${prefix}%`)));
  const purged: string[] = [];
  for (const org of retired) {
    const due = await withTenant(
      { orgId: org.id },
      async (tx) => {
        const [row] = await tx
          .select({ purgeAfter: subscriptions.purgeAfter, purgedAt: subscriptions.purgedAt })
          .from(subscriptions)
          .where(eq(subscriptions.orgId, org.id));
        return Boolean(
          row && !row.purgedAt && row.purgeAfter && row.purgeAfter.getTime() <= now.getTime(),
        );
      },
      database,
    );
    if (!due) continue;
    const result = await purgeRetiredDemo(
      org.id,
      {
        database,
        clock: { now: () => now },
        ...(deps.storage ? { storage: deps.storage } : {}),
      },
      prefix,
    );
    if (result.purged) purged.push(org.id);
  }
  return purged;
}
