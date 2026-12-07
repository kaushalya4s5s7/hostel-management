import { createHash } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { EXPORT_REGISTRY } from "@/server/export/registry";
import { requestOrgExport } from "@/server/export/service";
import { createLocalStorage } from "@/server/files/local";
import { resolveCtx, resolvePortalCtx } from "@/server/identity/ctx";
import { requestExport } from "@/server/reports";
import { createLogger } from "@/server/logger";
import { purgeOrganisation, type PurgeDeps } from "@/server/platform";
import { requestClosure } from "@/server/subscriptions";
import { adminDatabaseUrl } from "../support/database";
import { codeOf, database, newOrg, pool, type Org } from "../support/inventory";
import { letters, seedOrgData, type OrgData } from "../support/org-data";

/**
 * AC8: purge of a closed organisation, on the test database only. Organisation A is closed and
 * purged; organisation B, seeded the same way, must not change by a byte. Canary values sit in
 * every personal column, so the scan for them after the purge is the proof that nothing
 * personal is left outside the tables registered `retain`.
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/server/identity", async () => {
  const { AppError } = await import("@/server/errors");
  const { resolveCtx } = await import("@/server/identity/ctx");
  const { database } = await import("../support/inventory");
  return {
    getCtx: async (slug: string) => {
      const userId = state.userId;
      const result = await resolveCtx(
        database,
        userId
          ? {
              sessionId: `s-${userId}`,
              userId,
              name: userId,
              email: `${userId}@session.example`,
              emailVerified: true,
              twoFactorEnabled: true,
              activeMembershipId: null,
            }
          : null,
        slug,
      );
      if (result.status === "ok") return result.ctx;
      throw new AppError(
        result.status === "unauthenticated" ? "UNAUTHENTICATED" : "NOT_FOUND",
        "We couldn't find that.",
      );
    },
  };
});
vi.mock("@/server/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/logger")>()),
  requestLogger: async () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}));

const admin = new Client({ connectionString: adminDatabaseUrl() });
const T0 = "2026-12-07T10:00:00Z";
const DAY = 86_400_000;
const clock = fakeClock(T0);
let dir: string;
let storage: ReturnType<typeof createLocalStorage>;
let a: OrgData;
let b: OrgData;
const aKeys: string[] = [];
const bKeys: string[] = [];
let aExportId = "";
let residentUserId = "";
const aOwnerSlug = () => a.org.slug;
let oldSlug = "";

const platformAdmin = {
  userId: "platform-purge-admin",
  sessionId: "s",
  name: "Operator",
  email: "operator@platform.example",
  roles: ["platform_admin" as const],
};
const deps = (over: Partial<PurgeDeps> = {}): PurgeDeps => ({
  database,
  clock,
  storage,
  ...over,
});
const session = (userId: string) => ({
  sessionId: `s-${userId}`,
  userId,
  name: userId,
  email: `${userId}@session.example`,
  emailVerified: true,
  twoFactorEnabled: true,
  activeMembershipId: null,
});

/** Every tenant table of the schema (with `org_id`), as the administrator sees it. */
async function tenantTables(): Promise<string[]> {
  const { rows } = await admin.query<{ name: string }>(
    `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from pg_attribute x where x.attrelid = c.oid
                     and x.attname = 'org_id' and not x.attisdropped)
      order by 1`,
  );
  return rows.map((row) => row.name);
}

/** A hash of everything an organisation owns (its rows in every tenant table and its own row). */
async function dumpHash(orgId: string): Promise<string> {
  const hash = createHash("sha256");
  for (const table of await tenantTables()) {
    const { rows } = await admin.query<{ j: string }>(
      `select row_to_json(t)::text as j from "${table}" t where org_id = $1 order by 1`,
      [orgId],
    );
    hash.update(`${table}\n${rows.map((row) => row.j).join("\n")}\n`);
  }
  const { rows } = await admin.query<{ j: string }>(
    `select row_to_json(o)::text as j from organizations o where id = $1`,
    [orgId],
  );
  hash.update(rows[0]!.j);
  return hash.digest("hex");
}

async function put(key: string): Promise<void> {
  const writer = await storage.writeObject(key, "application/pdf");
  await writer.write(new TextEncoder().encode("%PDF-1.4 purge test"));
  await writer.finish();
}

async function objectsOf(orgId: string): Promise<string[]> {
  try {
    return await readdir(join(dir, "org", orgId));
  } catch {
    return [];
  }
}

async function subscriptionOf(orgId: string) {
  const { rows } = await admin.query<{ status: string; purged_at: Date | null }>(
    `select status, purged_at from subscriptions where org_id = $1`,
    [orgId],
  );
  return rows[0]!;
}

async function auditCount(orgId: string, action: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    `select count(*)::text as n from audit_log where org_id = $1 and action = $2`,
    [orgId, action],
  );
  return Number(rows[0]!.n);
}

/** A second organisation that is closed and due, for the refused cases. */
async function closedDueOrg(label: string): Promise<Org> {
  const org = await newOrg(label);
  await requestClosure(
    org.ownerCtx,
    { confirmSlug: org.slug },
    { database, clock: fakeClock(T0), limits: { CLOSURE_RETENTION_DAYS: 30 } },
  );
  return org;
}

beforeAll(async () => {
  await admin.connect();
  dir = await mkdtemp(join(tmpdir(), "hostel-purge-"));
  storage = createLocalStorage({ dir, secret: "test-only-secret-0123456789abcdef-purge" });
  a = await seedOrgData("purgea");
  b = await seedOrgData("purgeb");
  oldSlug = a.org.slug;

  // A resident with a portal login, a ticket photo and a pending upload in each organisation.
  residentUserId = `resident-${letters(8)}`;
  await admin.query(
    `insert into "user" (id, name, email, email_verified) values ($1, $1, $2, true)`,
    [residentUserId, `${residentUserId}@portal.example`],
  );
  await admin.query(
    `insert into memberships (org_id, user_id, role, all_properties) values ($1, $2, 'resident', false)`,
    [a.org.orgId, residentUserId],
  );
  await admin.query(`update residents set user_id = $1 where id = $2`, [
    residentUserId,
    a.residentId,
  ]);
  for (const [data, keys] of [
    [a, aKeys],
    [b, bKeys],
  ] as const) {
    const photoKey = `org/${data.org.orgId}/${crypto.randomUUID()}`;
    const pendingKey = `org/${data.org.orgId}/${crypto.randomUUID()}`;
    await admin.query(
      `insert into documents (org_id, owner_type, owner_id, kind, storage_key, file_name,
                              content_type, size_bytes, status, uploaded_by)
       values ($1, 'ticket', $2, 'photo', $3, $4, 'image/png', 99, 'uploaded', $5),
              ($1, 'resident', $6, 'agreement', $7, $8, 'application/pdf', 99, 'pending_upload', $5)`,
      [
        data.org.orgId,
        data.ticketId,
        photoKey,
        `${data.canaries.stem}photo.png`,
        data.org.ownerId,
        data.residentId,
        pendingKey,
        `${data.canaries.stem}pending.pdf`,
      ],
    );
    keys.push(data.documentKey, photoKey, pendingKey);
    for (const key of [data.documentKey, photoKey, pendingKey]) await put(key);
  }
  // An export archive in each organisation (its object is deleted at purge too).
  for (const data of [a, b]) {
    const result = await requestOrgExport(data.org.ownerCtx, {
      database,
      clock: fakeClock(new Date()),
      storage,
      logger: createLogger({ level: "silent" }),
      limits: {
        ORG_EXPORT_MAX_ROWS: 500_000,
        ORG_EXPORT_BUDGET_SECONDS: 40,
        ORG_EXPORT_MAX_PER_DAY: 5,
        ORG_EXPORT_KEEP_DAYS: 7,
      },
    });
    expect(result.status).toBe("ready");
    const { rows } = await admin.query<{ storage_key: string }>(
      `select storage_key from org_exports where id = $1`,
      [result.exportId],
    );
    (data === a ? aKeys : bKeys).push(rows[0]!.storage_key);
    if (data === a) aExportId = result.exportId;
  }
  // dashboard-and-reports: a generated report file in each organisation.
  for (const data of [a, b]) {
    const limits = {
      PAGE_SIZE: 20,
      MAX_PAGE_SIZE: 100,
      DASHBOARD_WINDOW_DAYS: 7,
      JOB_MAX_ATTEMPTS: 5,
      JOB_BATCH_SECONDS: 40,
      JOB_KICK_SECONDS: 10,
      EXPORT_MAX_ROWS: 1000,
      EXPORT_PDF_MAX_ROWS: 100,
      EXPORT_KEEP_DAYS: 7,
    };
    const requested = await requestExport(
      data.org.ownerCtx,
      { report: "expenses", format: "csv", filters: {}, idempotencyKey: crypto.randomUUID() },
      {
        database,
        // A minute ahead, so the job is due when its transaction's own now() is later.
        clock: fakeClock(new Date(Date.now() + 60_000)),
        limits,
        services: { storage, exportLimits: limits },
      },
    );
    const { rows } = await admin.query<{ storage_key: string | null; status: string }>(
      `select storage_key, status from report_exports where id = $1`,
      [requested.exportId],
    );
    expect(rows[0]!.status).toBe("ready");
    (data === a ? aKeys : bKeys).push(rows[0]!.storage_key!);
  }
  // Close A. The retention window ends 30 days later.
  await requestClosure(
    a.org.ownerCtx,
    { confirmSlug: a.org.slug },
    { database, clock, limits: { CLOSURE_RETENTION_DAYS: 30 } },
  );
}, 120_000);

afterAll(async () => {
  await admin.end();
  await pool.end();
});

describe("purgeOrganisation, refused cases (AC8)", () => {
  // AC8
  it("refuses an organisation before its purge date, and one that is not closed", async () => {
    clock.set(new Date(new Date(T0).getTime() + 30 * DAY - 1));
    const before = await dumpHash(a.org.orgId);
    expect(
      await codeOf(
        purgeOrganisation(platformAdmin, { orgId: a.org.orgId, confirmSlug: a.org.slug }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    const open = await newOrg("purge-open");
    clock.set(new Date(new Date(T0).getTime() + 31 * DAY));
    expect(
      await codeOf(
        purgeOrganisation(platformAdmin, { orgId: open.orgId, confirmSlug: open.slug }, deps()),
      ),
    ).toBe("INVALID_TRANSITION");
    expect(await dumpHash(a.org.orgId)).toBe(before);
    expect((await objectsOf(a.org.orgId)).length).toBe(aKeys.length);
  });

  // AC8
  it("refuses an owner and a support operator with FORBIDDEN", async () => {
    clock.set(new Date(new Date(T0).getTime() + 31 * DAY));
    const asOwner = { ...platformAdmin, userId: a.org.ownerId, roles: [] };
    const asSupport = { ...platformAdmin, roles: ["support_operator" as const] };
    for (const who of [asOwner, asSupport]) {
      expect(
        await codeOf(
          purgeOrganisation(who, { orgId: a.org.orgId, confirmSlug: a.org.slug }, deps()),
        ),
      ).toBe("FORBIDDEN");
    }
    expect((await objectsOf(a.org.orgId)).length).toBe(aKeys.length);
  });

  // AC8
  it("refuses the demo organisation with FORBIDDEN", async () => {
    const demo = await closedDueOrg("purge-demo");
    await admin.query(`update organizations set is_demo = true where id = $1`, [demo.orgId]);
    clock.set(new Date(new Date(T0).getTime() + 31 * DAY));
    expect(
      await codeOf(
        purgeOrganisation(platformAdmin, { orgId: demo.orgId, confirmSlug: demo.slug }, deps()),
      ),
    ).toBe("FORBIDDEN");
    expect((await subscriptionOf(demo.orgId)).purged_at).toBeNull();
  });

  // AC8
  it("refuses a wrong slug with VALIDATION_FAILED, and an unknown organisation with NOT_FOUND", async () => {
    clock.set(new Date(new Date(T0).getTime() + 31 * DAY));
    const before = await dumpHash(a.org.orgId);
    const error = await purgeOrganisation(
      platformAdmin,
      { orgId: a.org.orgId, confirmSlug: `${a.org.slug}-x` },
      deps(),
    ).catch((e: unknown) => e);
    expect((error as { code: string }).code).toBe("VALIDATION_FAILED");
    expect(Object.keys((error as { fieldErrors: object }).fieldErrors)).toEqual(["confirmSlug"]);
    expect(
      await codeOf(
        purgeOrganisation(
          platformAdmin,
          { orgId: "00000000-0000-4000-8000-000000000000", confirmSlug: "x" },
          deps(),
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(purgeOrganisation(platformAdmin, { orgId: "nope", confirmSlug: "x" }, deps())),
    ).toBe("NOT_FOUND");
    expect(await dumpHash(a.org.orgId)).toBe(before);
    expect((await objectsOf(a.org.orgId)).length).toBe(aKeys.length);
  });
});

describe("purgeOrganisation (AC8)", () => {
  let bBefore: string;
  let aAuditBefore = 0;
  let aEventsBefore = 0;

  beforeAll(async () => {
    clock.set(new Date(new Date(T0).getTime() + 30 * DAY));
    bBefore = await dumpHash(b.org.orgId);
    aAuditBefore = Number(
      (
        await admin.query<{ n: string }>(
          `select count(*)::text as n from audit_log where org_id = $1`,
          [a.org.orgId],
        )
      ).rows[0]!.n,
    );
    aEventsBefore = Number(
      (
        await admin.query<{ n: string }>(
          `select count(*)::text as n from ticket_events where org_id = $1`,
          [a.org.orgId],
        )
      ).rows[0]!.n,
    );
  });

  // AC8
  it("finishes on retry after an interruption between the file step and the transaction", async () => {
    const error = await purgeOrganisation(
      platformAdmin,
      { orgId: a.org.orgId, confirmSlug: a.org.slug },
      deps({
        afterFiles: async () => {
          throw new Error("interrupted after the file step");
        },
      }),
    ).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/interrupted/);
    // The files are gone, the organisation is still closed and not purged, nothing personal moved.
    expect(await objectsOf(a.org.orgId)).toEqual([]);
    expect(await subscriptionOf(a.org.orgId)).toMatchObject({ status: "closed", purged_at: null });
    const { rows } = await admin.query(
      `select 1 from residents where org_id = $1 and full_name like $2`,
      [a.org.orgId, `%${a.canaries.stem}%`],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(await auditCount(a.org.orgId, "org.purged")).toBe(0);

    const result = await purgeOrganisation(
      platformAdmin,
      { orgId: a.org.orgId, confirmSlug: a.org.slug },
      deps(),
    );
    expect(result).toMatchObject({ purged: true });
    expect((await subscriptionOf(a.org.orgId)).purged_at).toBeInstanceOf(Date);
  });

  // AC8
  it("has deleted every stored object of the organisation", async () => {
    expect(await objectsOf(a.org.orgId)).toEqual([]);
    for (const key of aKeys) expect(await storage.readHead(key, 1)).toEqual({ exists: false });
    // …and marked the records, without losing them.
    const { rows } = await admin.query<{ status: string }>(
      `select distinct status from documents where org_id = $1`,
      [a.org.orgId],
    );
    expect(rows.map((row) => row.status)).toEqual(["purged"]);
    const exports = await admin.query<{ status: string }>(
      `select distinct status from org_exports where org_id = $1`,
      [a.org.orgId],
    );
    expect(exports.rows.map((row) => row.status)).toEqual(["purged"]);
  });

  // dashboard-and-reports (AC17)
  it("deleted the report export files and anonymised expense vendors and descriptions", async () => {
    const files = await admin.query<{ storage_key: string }>(
      `select storage_key from report_exports where org_id = $1`,
      [a.org.orgId],
    );
    expect(files.rows).toHaveLength(1);
    expect(await storage.readHead(files.rows[0]!.storage_key, 1)).toEqual({ exists: false });
    const expenses = await admin.query(
      `select vendor, description, amount_paise::text, spent_on::text from expenses where org_id = $1`,
      [a.org.orgId],
    );
    // Amounts and dates stay; only the free text is replaced.
    expect(expenses.rows).toEqual([
      { vendor: "Removed", description: null, amount_paise: "250000", spent_on: "2026-12-05" },
    ]);
    const other = await admin.query(`select vendor from expenses where org_id = $1`, [b.org.orgId]);
    expect(other.rows[0]!.vendor).toContain(b.canaries.stem);
  });

  // AC8
  it("left no canary in any tenant table except those registered retain", async () => {
    const retained = new Set(
      EXPORT_REGISTRY.flatMap((entry) =>
        entry.table && entry.purge.kind === "retain" ? [entry.table] : [],
      ),
    );
    // The retained set comes from the registry, where every `retain` carries its reason (the
    // registry test). The two tables with a recorded limit (KD100) must still be among them.
    expect(retained.has("audit_log")).toBe(true);
    expect(retained.has("ticket_events")).toBe(true);
    // Canaries sit only in personal columns of anonymise tables, so any anonymise table that
    // keeps one fails the scan below.
    for (const entry of EXPORT_REGISTRY) {
      if (entry.table && entry.purge.kind === "anonymise")
        expect(retained.has(entry.table)).toBe(false);
    }
    const needles = [...a.canaries.words, a.canaries.phone, a.canaries.emergencyPhone];
    expect(needles.length).toBeGreaterThan(20);
    const leaks: string[] = [];
    for (const table of await tenantTables()) {
      if (retained.has(table)) continue;
      const { rows } = await admin.query<{ j: string }>(
        `select lower(row_to_json(t)::text) as j from "${table}" t where org_id = $1`,
        [a.org.orgId],
      );
      for (const row of rows) {
        for (const needle of needles) {
          if (row.j.includes(needle.toLowerCase())) leaks.push(`${table}: ${needle}`);
        }
      }
    }
    expect(leaks).toEqual([]);
    // The retained tables do still hold them: that is the recorded limit (KD100), not an accident.
    const { rows: audit } = await admin.query(
      `select 1 from audit_log where org_id = $1 and lower(reason) like $2`,
      [a.org.orgId, `%${a.canaries.stem.toLowerCase()}%`],
    );
    expect(audit.length).toBeGreaterThan(0);
    const { rows: events } = await admin.query(
      `select 1 from ticket_events where org_id = $1 and lower(note) like $2`,
      [a.org.orgId, `%${a.canaries.stem.toLowerCase()}%`],
    );
    expect(events.length).toBeGreaterThan(0);
  });

  // AC8
  it("anonymised through the registry: placeholders, nulls and no row lost", async () => {
    const { rows } = await admin.query<Record<string, unknown>>(
      `select * from residents where org_id = $1`,
      [a.org.orgId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      full_name: "Deleted resident",
      phone_e164: "+910000000000",
      email: null,
      emergency_name: null,
      id_doc_last4: null,
      notes: null,
      user_id: null,
      // Not personal: kept.
      id_doc_type: "passport",
      status: "prospect",
    });
    const tickets = await admin.query(
      `select title, description, location_note from tickets where org_id = $1`,
      [a.org.orgId],
    );
    expect(tickets.rows).toEqual([
      { title: "Deleted", description: "Deleted", location_note: null },
    ]);
    const invitations = await admin.query<{ email: string; revoked_at: Date | null }>(
      `select email, revoked_at from invitations where org_id = $1`,
      [a.org.orgId],
    );
    expect(invitations.rows.every((row) => row.email === "deleted@deleted.invalid")).toBe(true);
    expect(invitations.rows.every((row) => row.revoked_at !== null)).toBe(true);
    // Operational rows stay: stays, beds, properties (renamed).
    const counts = await admin.query<{ stays: string; beds: string }>(
      `select (select count(*) from stays where org_id = $1) as stays,
              (select count(*) from beds where org_id = $1) as beds`,
      [a.org.orgId],
    );
    expect(counts.rows[0]).toEqual({ stays: "1", beds: "1" });
  });

  // AC8
  it("kept the append-only records, and wrote one org.purged audit row", async () => {
    const audit = await admin.query<{ n: string }>(
      `select count(*)::text as n from audit_log where org_id = $1`,
      [a.org.orgId],
    );
    expect(Number(audit.rows[0]!.n)).toBe(aAuditBefore + 1);
    const events = await admin.query<{ n: string }>(
      `select count(*)::text as n from ticket_events where org_id = $1`,
      [a.org.orgId],
    );
    expect(Number(events.rows[0]!.n)).toBe(aEventsBefore);
    expect(await auditCount(a.org.orgId, "org.purged")).toBe(1);
    const { rows } = await admin.query<{
      actor_user_id: string;
      actor_role: string;
      entity_id: string;
    }>(
      `select actor_user_id, actor_role, entity_id from audit_log where org_id = $1 and action = 'org.purged'`,
      [a.org.orgId],
    );
    expect(rows[0]).toEqual({
      actor_user_id: platformAdmin.userId,
      actor_role: "platform_admin",
      entity_id: a.org.orgId,
    });
  });

  // AC8
  it("revoked every membership, renamed the organisation and freed the old slug", async () => {
    const active = await admin.query(
      `select 1 from memberships where org_id = $1 and status = 'active'`,
      [a.org.orgId],
    );
    expect(active.rows).toHaveLength(0);
    const org = await admin.query<{ name: string; slug: string }>(
      `select name, slug from organizations where id = $1`,
      [a.org.orgId],
    );
    expect(org.rows[0]).toEqual({
      name: "Deleted organisation",
      slug: `deleted-${a.org.orgId.replace(/-/g, "").slice(0, 12)}`,
    });
    // A new sign-up can take the old slug.
    await admin.query(`insert into organizations (name, slug) values ('Reborn', $1)`, [oldSlug]);
    await admin.query(`delete from organizations where slug = $1 and name = 'Reborn'`, [oldSlug]);
  });

  // AC8
  it("gives the owner, staff, resident and operator a 404, and the export link too", async () => {
    for (const userId of [a.org.ownerId, a.staff.userId, a.operatorUserId]) {
      expect(await resolveCtx(database, session(userId), oldSlug), userId).toEqual({
        status: "not-found",
      });
      expect(
        await resolveCtx(
          database,
          session(userId),
          `deleted-${a.org.orgId.replace(/-/g, "").slice(0, 12)}`,
        ),
        userId,
      ).toEqual({ status: "not-found" });
    }
    expect(await resolvePortalCtx(database, session(residentUserId))).toEqual({
      status: "not-found",
    });
    state.userId = a.org.ownerId;
    const { GET } = await import("../../src/app/api/org-exports/[exportId]/route");
    const response = await GET(
      new Request(`http://localhost/api/org-exports/${aExportId}?org=${oldSlug}`),
      { params: Promise.resolve({ exportId: aExportId }) } as never,
    );
    expect(response.status).toBe(404);
  });

  // AC8
  it("left organisation B byte for byte unchanged, files included", async () => {
    expect(await dumpHash(b.org.orgId)).toBe(bBefore);
    for (const key of bKeys) expect((await storage.readHead(key, 1)).exists, key).toBe(true);
    expect((await objectsOf(b.org.orgId)).length).toBe(bKeys.length);
    expect((await subscriptionOf(b.org.orgId)).purged_at).toBeNull();
  });

  // AC8
  it("is safe to run again: nothing changes, no second audit row", async () => {
    const before = await dumpHash(a.org.orgId);
    const again = await purgeOrganisation(
      platformAdmin,
      { orgId: a.org.orgId, confirmSlug: "anything" },
      deps(),
    );
    expect(again).toEqual({ purged: false, deletedObjects: 0 });
    expect(await dumpHash(a.org.orgId)).toBe(before);
    expect(await auditCount(a.org.orgId, "org.purged")).toBe(1);
  });

  it("can't be reopened after the purge", async () => {
    const { reopenOrganisation } = await import("@/server/subscriptions");
    // The owner has no membership left, so a context built earlier is all there is to try.
    const ownerCtx = { ...a.org.ownerCtx, subscriptionStatus: "closed" as const };
    expect(await codeOf(reopenOrganisation(ownerCtx, { database, clock }))).toBe(
      "INVALID_TRANSITION",
    );
    expect(aOwnerSlug()).toBe(oldSlug);
  });
});
