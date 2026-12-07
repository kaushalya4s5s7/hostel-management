import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import {
  documents,
  importBatches,
  invitations,
  memberships,
  orgExports,
  organizations,
  reportExports,
  subscriptions,
} from "../db/schema";
import { markPurging, withTenant } from "../db/tenant";
import { AppError } from "../errors";
import { EXPORT_REGISTRY } from "../export/registry";
import { getStorage, type FileStorage } from "../files";
import { authorizePlatform, platformActorRole, type PlatformCtx } from "../identity/platform";
import { subscriptionFor } from "../subscriptions/service";

/*
 * Purge after the retention window (F17.2, N6; spec subscriptions-part-2, [added] A103, ADR-024).
 * A platform admin starts it for a closed organisation whose `purge_after` has passed. Stored
 * objects are deleted first (idempotent), then one tenant transaction anonymises the personal
 * columns every registry entry names, revokes the memberships, renames the organisation (which
 * frees its slug) and records `org.purged`. Append-only records (`audit_log`, `ticket_events`)
 * are retained by their registry entries. It runs as `app_rw` inside `withTenant`: never a
 * bypass of RLS. An interrupted purge is finished by running it again.
 */

export interface PurgeDeps {
  database?: Database;
  clock?: Clock;
  storage?: FileStorage;
  /** For tests: runs between the file step and the transaction (to interrupt a purge). */
  afterFiles?: () => Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "We couldn't find that.";
/** Objects deleted per storage call. */
export const PURGE_BATCH = 1000;

export const purgeOrganisationSchema = z.strictObject({
  orgId: z.string().max(64),
  confirmSlug: z.string({ error: "Type the organisation's slug to confirm." }).max(64),
});

export interface PurgeResult {
  /** False when the organisation had been purged already (a retry of a finished purge). */
  purged: boolean;
  deletedObjects: number;
}

function fieldError(field: string, message: string): never {
  throw new AppError("VALIDATION_FAILED", "Some fields need attention.", { [field]: [message] });
}

export async function purgeOrganisation(
  ctx: PlatformCtx,
  rawInput: z.input<typeof purgeOrganisationSchema>,
  deps: PurgeDeps = {},
): Promise<PurgeResult> {
  authorizePlatform(ctx, "platform.manage");
  const input = purgeOrganisationSchema.parse(rawInput);
  if (!UUID.test(input.orgId)) throw new AppError("NOT_FOUND", NOT_FOUND);
  const database = deps.database ?? db();
  const orgId = input.orgId;

  const [org] = await database
    .select({ id: organizations.id, slug: organizations.slug, isDemo: organizations.isDemo })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) throw new AppError("NOT_FOUND", NOT_FOUND);
  if (org.isDemo) throw new AppError("FORBIDDEN", "The demo organisation can't be purged.");
  return purgeCore(
    org,
    input.confirmSlug,
    { userId: ctx.userId, role: platformActorRole(ctx) },
    deps,
  );
}

/** The slug prefix of a retired demo organisation (release AC7): `<prefix><YYYYMMDD>`. */
export const RETIRED_DEMO_SLUG_PREFIX = "demo-hostels-retired-";

/**
 * Purges one *retired* demo organisation whose retention window has ended (the nightly demo
 * reset, release AC7). The exception of A104 stays for the live demo: this refuses
 * (`FORBIDDEN`) anything that is not a demo organisation under a retired slug. No platform
 * session is involved, so the audit row's actor is the system.
 */
export async function purgeRetiredDemo(
  orgId: string,
  deps: PurgeDeps = {},
  slugPrefix: string = RETIRED_DEMO_SLUG_PREFIX,
): Promise<PurgeResult> {
  if (!UUID.test(orgId)) throw new AppError("NOT_FOUND", NOT_FOUND);
  // Tests retire under their own demo slug; the prefix always names a retired organisation.
  if (!slugPrefix.endsWith("-retired-")) throw new AppError("FORBIDDEN", NOT_FOUND);
  const database = deps.database ?? db();
  const [org] = await database
    .select({ id: organizations.id, slug: organizations.slug, isDemo: organizations.isDemo })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) throw new AppError("NOT_FOUND", NOT_FOUND);
  if (!org.isDemo || !org.slug.startsWith(slugPrefix)) {
    throw new AppError("FORBIDDEN", "Only a retired demo organisation can be purged this way.");
  }
  return purgeCore(org, org.slug, null, deps);
}

/** The purge itself, after its caller decided the organisation may be purged. */
async function purgeCore(
  org: { id: string; slug: string },
  confirmSlug: string,
  actor: { userId: string; role: string } | null,
  deps: PurgeDeps,
): Promise<PurgeResult> {
  const database = deps.database ?? db();
  const clock = deps.clock ?? systemClock;
  const orgId = org.id;

  // Looked at before anything is deleted; the transaction below looks again under a lock.
  const subscription = await withTenant({ orgId }, (tx) => subscriptionFor(tx, orgId), database);
  if (!subscription) throw new AppError("NOT_FOUND", NOT_FOUND);
  if (subscription.purgedAt) return { purged: false, deletedObjects: 0 };
  if (confirmSlug !== org.slug) {
    fieldError("confirmSlug", "Type the organisation's slug exactly to confirm.");
  }
  assertDue(subscription, clock.now());

  // 1. Every stored object of the organisation: resident documents, ticket photos, pending
  // uploads and export archives. Deleting a missing object is not an error, so a retry is safe.
  const storage = deps.storage ?? getStorage();
  const keys = await withTenant(
    { orgId },
    async (tx) => {
      const docKeys = await tx
        .select({ key: documents.storageKey })
        .from(documents)
        .where(and(eq(documents.orgId, orgId), ne(documents.status, "purged")));
      const exportKeys = await tx
        .select({ key: orgExports.storageKey })
        .from(orgExports)
        .where(and(eq(orgExports.orgId, orgId), ne(orgExports.status, "purged")));
      // dashboard-and-reports: generated report files
      const reportKeys = await tx
        .select({ key: reportExports.storageKey })
        .from(reportExports)
        .where(eq(reportExports.orgId, orgId));
      // bulk-import: a batch's file is kept until it is committed or cancelled.
      const importKeys = await tx
        .select({ key: importBatches.storageKey })
        .from(importBatches)
        .where(and(eq(importBatches.orgId, orgId), sql`${importBatches.storageKey} is not null`));
      return [...docKeys, ...exportKeys, ...reportKeys, ...importKeys].flatMap((row) =>
        row.key ? [row.key] : [],
      );
    },
    database,
  );
  for (let start = 0; start < keys.length; start += PURGE_BATCH) {
    await storage.deleteObjects(keys.slice(start, start + PURGE_BATCH));
  }
  await deps.afterFiles?.();

  // 2. One transaction, the subscription locked first: nothing half-done is ever visible.
  return withTenant(
    { orgId },
    async (tx) => {
      // Transaction-local flag: only the purge may write placeholders into text the database
      // otherwise keeps immutable (scheduled announcements, expenses).
      await markPurging(tx);
      const locked = await subscriptionFor(tx, orgId, "update");
      if (!locked) throw new AppError("NOT_FOUND", NOT_FOUND);
      if (locked.purgedAt) return { purged: false, deletedObjects: 0 };
      const now = clock.now();
      assertDue(locked, now);

      const counts: Record<string, number> = {};
      // Pending invitations first, so the pending-unique index never sees the placeholder twice.
      const revoked = await tx
        .update(invitations)
        .set({ revokedAt: now })
        .where(
          and(
            eq(invitations.orgId, orgId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .returning({ id: invitations.id });
      counts.invitations_revoked = revoked.length;

      // Every registry entry's anonymise rule: built from the registry, so a later feature's
      // table is purged by its own entry alone. `retain` entries are left as they are.
      for (const entry of EXPORT_REGISTRY) {
        if (!entry.table || entry.purge.kind !== "anonymise") continue;
        const assignments = Object.entries(entry.purge.set).map(
          ([column, value]) => sql`${sql.identifier(column)} = ${value}`,
        );
        if (assignments.length === 0) continue;
        const result = await tx.execute(
          sql`update ${sql.identifier(entry.table)} set ${sql.join(assignments, sql`, `)}
              where org_id = ${orgId}`,
        );
        counts[entry.table] = result.rowCount ?? 0;
      }

      // bulk-import: the files are deleted, so the keys go too.
      const imports = await tx
        .update(importBatches)
        .set({ storageKey: null })
        .where(and(eq(importBatches.orgId, orgId), sql`${importBatches.storageKey} is not null`))
        .returning({ id: importBatches.id });
      counts.import_batches_files = imports.length;

      const docs = await tx
        .update(documents)
        .set({ status: "purged" })
        .where(eq(documents.orgId, orgId))
        .returning({ id: documents.id });
      counts.documents_purged = docs.length;
      const exportsPurged = await tx
        .update(orgExports)
        .set({
          status: "purged",
          failureReason: sql`coalesce(${orgExports.failureReason}, 'purged')`,
        })
        .where(and(eq(orgExports.orgId, orgId), ne(orgExports.status, "purged")))
        .returning({ id: orgExports.id });
      counts.org_exports_purged = exportsPurged.length;
      const members = await tx
        .update(memberships)
        .set({ status: "revoked", revokedAt: now })
        .where(and(eq(memberships.orgId, orgId), eq(memberships.status, "active")))
        .returning({ id: memberships.id });
      counts.memberships_revoked = members.length;

      // `organizations` is global (no RLS): updated by id in this same transaction. The new slug
      // frees the old one for a new sign-up.
      await tx
        .update(organizations)
        .set({
          name: "Deleted organisation",
          slug: `deleted-${orgId.replace(/-/g, "").slice(0, 12)}`,
        })
        .where(eq(organizations.id, orgId));
      await tx
        .update(subscriptions)
        .set({ purgedAt: now, updatedAt: now })
        .where(eq(subscriptions.orgId, orgId));

      await recordAudit(tx, {
        orgId,
        actor,
        action: "org.purged",
        entity: { type: "organization", id: orgId },
        before: { status: "closed", purgeAfter: locked.purgeAfter?.toISOString() ?? null },
        after: { purgedAt: now.toISOString(), deletedObjects: keys.length, rows: counts },
      });
      return { purged: true, deletedObjects: keys.length };
    },
    database,
  );
}

/** Purge needs a closed organisation whose retention window has ended (`now >= purge_after`). */
function assertDue(
  subscription: { storedStatus: string; purgeAfter: Date | null },
  now: Date,
): void {
  if (subscription.storedStatus !== "closed" || !subscription.purgeAfter) {
    throw new AppError("INVALID_TRANSITION", "Only a closed organisation can be purged.");
  }
  if (now.getTime() < subscription.purgeAfter.getTime()) {
    throw new AppError(
      "INVALID_TRANSITION",
      "The retention window hasn't ended: this organisation can't be purged yet.",
    );
  }
}
