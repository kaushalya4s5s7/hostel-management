import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock, type FakeClock } from "@/server/adapters/clock";
import { orgExports as orgExportsTable } from "@/server/db/schema";
import { withTenant } from "@/server/db/tenant";
import { countOrgRows, ExportTimeout, writeOrgArchive } from "@/server/export/generate";
import { EXPORT_REGISTRY } from "@/server/export/registry";
import {
  listOrgExports,
  requestOrgExport,
  type ExportDeps,
  type ExportLimits,
} from "@/server/export/service";
import type { FileStorage } from "@/server/files/types";
import { createLogger } from "@/server/logger";
import { grantSupportAccess } from "@/server/support";
import { createLocalStorage } from "@/server/files/local";
import { newStorageKey } from "@/server/files/keys";
import { adminDatabaseUrl } from "../support/database";
import {
  codeOf,
  ctxOf,
  database,
  newOrg,
  newStaff,
  pool,
  setSubscription,
} from "../support/inventory";
import { parseCsv } from "../support/csv-parse";
import { letters, seedOrgData, type OrgData } from "../support/org-data";

/**
 * AC2: the archive of one organisation holds every one of its rows and none of another's.
 * The archive is written to the local storage backend, read back and unzipped.
 */
const admin = new Client({ connectionString: adminDatabaseUrl() });
let a: OrgData;
let b: OrgData;
let dir: string;
const storage = () =>
  createLocalStorage({ dir, secret: "test-only-secret-0123456789abcdef-export" });

async function archiveOf(data: OrgData, pageRows?: number) {
  const key = newStorageKey(data.org.orgId);
  const writer = await storage().writeObject(key, "application/zip");
  const result = await withTenant(
    data.org,
    (tx) =>
      writeOrgArchive(tx, data.org.orgId, writer, {
        meta: {
          orgName: "Org A",
          orgSlug: data.org.slug,
          requestedBy: data.org.ownerId,
          generatedAt: new Date("2026-12-07T10:00:00Z"),
        },
        budgetMs: 40_000,
        clock: fakeClock("2026-12-07T10:00:00Z"),
        pageRows,
      }),
    database,
    { readOnly: true, isolation: "repeatable read" },
  );
  const { sizeBytes } = await writer.finish();
  const bytes = new Uint8Array(await readFile(join(dir, key)));
  return { result, sizeBytes, bytes, files: unzipSync(bytes) };
}

async function adminCount(table: string, orgId: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    `select count(*)::text as n from "${table}" where org_id = $1`,
    [orgId],
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  await admin.connect();
  dir = await mkdtemp(join(tmpdir(), "hostel-export-"));
  a = await seedOrgData("exporta", { formula: true });
  b = await seedOrgData("exportb");
}, 60_000);
afterAll(async () => {
  await admin.end();
  await pool.end();
});

describe("organisation archive", () => {
  // AC2
  it("has rows in every registered table, for both organisations", async () => {
    for (const data of [a, b]) {
      for (const entry of EXPORT_REGISTRY) {
        if (!entry.table) continue;
        expect(await adminCount(entry.table, data.org.orgId), entry.table).toBeGreaterThan(0);
      }
    }
  });

  // AC2
  it("holds manifest.json and one CSV per entry, with row counts equal to the database", async () => {
    const { result, files } = await archiveOf(a);
    expect(Object.keys(files).sort()).toEqual(
      ["manifest.json", ...EXPORT_REGISTRY.map((entry) => entry.file)].sort(),
    );
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as {
      format_version: number;
      organisation: { slug: string };
      requested_by: string;
      generated_at: string;
      files: { file: string; columns: string[]; rows: number }[];
    };
    expect(manifest.format_version).toBe(1);
    expect(manifest.organisation.slug).toBe(a.org.slug);
    expect(manifest.requested_by).toBe(a.org.ownerId);
    expect(manifest.generated_at).toBe("2026-12-07T10:00:00.000Z");

    for (const entry of EXPORT_REGISTRY) {
      const rows = parseCsv(strFromU8(files[entry.file]!));
      expect(rows[0], entry.file).toEqual([...entry.columns]);
      const expected = entry.table
        ? await adminCount(entry.table, a.org.orgId)
        : Number(
            (
              await admin.query<{ n: string }>(
                `select count(*)::text as n from "user" u where exists
                   (select 1 from memberships m where m.user_id = u.id and m.org_id = $1)`,
                [a.org.orgId],
              )
            ).rows[0]!.n,
          );
      expect(rows.length - 1, entry.file).toBe(expected);
      expect(result.rowCounts[entry.file], entry.file).toBe(expected);
      expect(manifest.files.find((f) => f.file === entry.file)?.rows, entry.file).toBe(expected);
    }
  });

  // AC2
  it("holds no value of the other organisation", async () => {
    const { files } = await archiveOf(a);
    const everything = Object.values(files)
      .map((bytes) => strFromU8(bytes))
      .join("\n");
    expect(everything).toContain(a.canaries.stem);
    expect(everything).not.toContain(b.canaries.stem);
    expect(everything).not.toContain(b.canaries.phone);
    expect(everything).not.toContain(b.org.orgId);
    expect(everything).not.toContain(b.org.ownerId);
    expect(everything).not.toContain(b.invitationEmail);
  });

  // AC2
  it("omits secrets, storage keys and idempotency keys, and holds no file bytes", async () => {
    const { files } = await archiveOf(a);
    const everything = Object.values(files)
      .map((bytes) => strFromU8(bytes))
      .join("\n");
    for (const name of ["token_hash", "storage_key", "idempotency_key", "check_in_key"]) {
      expect(everything).not.toContain(name);
    }
    expect(everything).not.toContain(a.documentKey);
    expect(everything).not.toContain(a.omitted.idempotencyKey);
    expect(everything).not.toContain(a.omitted.checkInKey);
    expect(everything).not.toContain(a.omitted.tokenHash);
    // The file's record is listed: its name, type and size, but no key.
    const documents = parseCsv(strFromU8(files["documents.csv"]!));
    expect(documents[0]).toContain("file_name");
    expect(documents[1]).toContain("1234");
    expect(documents[1]).toContain("application/pdf");
    // The ID proof appears only as its type and last 4 characters.
    const residents = parseCsv(strFromU8(files["residents.csv"]!));
    const header = residents[0]!;
    expect(residents[1]![header.indexOf("id_doc_type")]).toBe("passport");
    expect(residents[1]![header.indexOf("id_doc_last4")]).toBe("wxyz");
  });

  // AC2
  it("escapes formula cells, starts with a UTF-8 BOM and writes ISO 8601 timestamps", async () => {
    const { files } = await archiveOf(a);
    const raw = files["residents.csv"]!;
    expect([...raw.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = parseCsv(strFromU8(raw));
    const header = rows[0]!;
    const name = rows[1]![header.indexOf("full_name")]!;
    expect(name.startsWith(`'=HYPERLINK(`)).toBe(true);
    expect(rows[1]![header.indexOf("created_at")]).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    const stays = parseCsv(strFromU8(files["stays.csv"]!));
    const stayHeader = stays[0]!;
    expect(stays[1]![stayHeader.indexOf("billing_start")]).toBe("2026-12-07");
    expect(stays[1]![stayHeader.indexOf("monthly_rate_paise")]).toBe("650000");
    expect(stays[1]![stayHeader.indexOf("period")]).toBe("[2026-12-07,)");
    // Booleans and arrays.
    const types = parseCsv(strFromU8(files["room_types.csv"]!));
    expect(types[1]![types[0]!.indexOf("amenities")]).toBe('["fan"]');
    const memberships = parseCsv(strFromU8(files["memberships.csv"]!));
    expect(memberships[1]![memberships[0]!.indexOf("all_properties")]).toMatch(/^(true|false)$/);
    // A non-ASCII name survives.
    const b2 = await archiveOf(b);
    const bResidents = parseCsv(strFromU8(b2.files["residents.csv"]!));
    expect(bResidents[1]![bResidents[0]!.indexOf("full_name")]).toContain("Zoë Ñandú");
  });

  it("pages by key: a page of 1 row gives the same archive rows", async () => {
    const whole = await archiveOf(a);
    const paged = await archiveOf(a, 1);
    expect(paged.result.rowCounts).toEqual(whole.result.rowCounts);
    for (const entry of EXPORT_REGISTRY) {
      expect(strFromU8(paged.files[entry.file]!), entry.file).toBe(
        strFromU8(whole.files[entry.file]!),
      );
    }
  });

  it("reports the size and SHA-256 of what it wrote", async () => {
    const { result, sizeBytes, bytes } = await archiveOf(a);
    const { createHash } = await import("node:crypto");
    expect(result.sizeBytes).toBe(sizeBytes);
    expect(result.sizeBytes).toBe(bytes.length);
    expect(result.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("counts the rows it would write", async () => {
    const total = await withTenant(a.org, (tx) => countOrgRows(tx, a.org.orgId), database);
    const { result } = await archiveOf(a);
    expect(total).toBe(Object.values(result.rowCounts).reduce((sum, n) => sum + n, 0));
  });

  it("stops with ExportTimeout when the budget is spent", async () => {
    const clock = fakeClock("2026-12-07T10:00:00Z");
    const writer = await storage().writeObject(newStorageKey(a.org.orgId), "application/zip");
    const run = withTenant(
      a.org,
      (tx) => {
        // The clock jumps past the budget after the first page is read.
        const original = tx.execute.bind(tx);
        let calls = 0;
        tx.execute = ((...args: Parameters<typeof tx.execute>) => {
          if (++calls === 3) clock.advance(60_000);
          return original(...args);
        }) as typeof tx.execute;
        return writeOrgArchive(tx, a.org.orgId, writer, {
          meta: {
            orgName: "Org A",
            orgSlug: a.org.slug,
            requestedBy: a.org.ownerId,
            generatedAt: new Date(),
          },
          budgetMs: 40_000,
          clock,
        });
      },
      database,
      { readOnly: true, isolation: "repeatable read" },
    );
    await expect(run).rejects.toBeInstanceOf(ExportTimeout);
    await writer.abort();
  });
});

// ---------------------------------------------------------------------------------------------
// AC3: request, permissions, limits (ticket 02)
// ---------------------------------------------------------------------------------------------

const LIMITS: ExportLimits = {
  ORG_EXPORT_MAX_ROWS: 500_000,
  ORG_EXPORT_BUDGET_SECONDS: 40,
  ORG_EXPORT_MAX_PER_DAY: 5,
  ORG_EXPORT_KEEP_DAYS: 7,
};
const logger = createLogger({ level: "silent" });

/** Deps for one test: its own clock and limits, a storage that can be watched or held. */
function exportDeps(over: Partial<ExportDeps> & { clock?: FakeClock } = {}) {
  const clock = over.clock ?? fakeClock("2026-12-07T10:00:00Z");
  const deps: ExportDeps = {
    database,
    clock,
    storage: over.storage ?? storage(),
    limits: over.limits ?? LIMITS,
    logger,
  };
  return { deps, clock };
}

async function auditOf(orgId: string, entityId: string): Promise<string[]> {
  const { rows } = await admin.query<{ action: string }>(
    `select action from audit_log where org_id = $1 and entity_id = $2 order by id`,
    [orgId, entityId],
  );
  return rows.map((row) => row.action);
}

async function rowOf(exportId: string) {
  const { rows } = await admin.query<{
    status: string;
    failure_reason: string | null;
    storage_key: string | null;
    size_bytes: string | null;
    sha256: string | null;
    row_counts: Record<string, number> | null;
  }>(`select * from org_exports where id = $1`, [exportId]);
  return rows[0]!;
}

/** Every file under `dir/org/<orgId>`: what the organisation has in storage. */
async function objectsOf(orgId: string): Promise<string[]> {
  try {
    return await readdir(join(dir, "org", orgId));
  } catch {
    return [];
  }
}

describe("requestOrgExport (AC3)", () => {
  // AC3
  it("gives the owner a ready export, audited requested and ready, with its object in storage", async () => {
    const org = await newOrg("req-ok");
    const { deps } = exportDeps();
    const result = await requestOrgExport(org.ownerCtx, deps);
    expect(result).toMatchObject({ status: "ready", failureReason: null });
    const row = await rowOf(result.exportId);
    expect(row.status).toBe("ready");
    expect(row.storage_key).toMatch(new RegExp(`^org/${org.orgId}/`));
    const head = await storage().readHead(row.storage_key!, 4);
    expect(head).toMatchObject({ exists: true, sizeBytes: Number(row.size_bytes) });
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await auditOf(org.orgId, result.exportId)).toEqual([
      "org_export.requested",
      "org_export.ready",
    ]);
    // The archive itself is the owner's own organisation, whole.
    const zipped = unzipSync(new Uint8Array(await readFile(join(dir, row.storage_key!))));
    expect(JSON.parse(strFromU8(zipped["manifest.json"]!)).organisation.slug).toBe(org.slug);
  });

  // AC3
  it.each(["admin", "warden", "accountant", "maintenance"] as const)(
    "refuses a %s with FORBIDDEN and stores nothing",
    async (role) => {
      const org = await newOrg(`req-${role}`);
      const member = await newStaff(org, role);
      const { deps } = exportDeps();
      expect(await codeOf(requestOrgExport(member.ctx, deps))).toBe("FORBIDDEN");
      const { rows } = await admin.query(`select 1 from org_exports where org_id = $1`, [
        org.orgId,
      ]);
      expect(rows).toHaveLength(0);
    },
  );

  // AC3
  it("refuses a support context with FORBIDDEN", async () => {
    const org = await newOrg("req-support");
    const operatorId = `operator-${letters(8)}`;
    await admin.query(
      `insert into "user" (id, name, email, email_verified, two_factor_enabled)
       values ($1, $1, $2, true, true)`,
      [operatorId, `${operatorId}@platform.example`],
    );
    await admin.query(
      `insert into platform_roles (user_id, role) values ($1, 'support_operator')`,
      [operatorId],
    );
    await grantSupportAccess(
      org.ownerCtx,
      { email: `${operatorId}@platform.example`, hours: 1, reason: "Check" },
      { database, limits: { SUPPORT_ACCESS_MAX_HOURS: 72 } },
    );
    const support = await ctxOf(operatorId, org.slug);
    expect(support.support).toBeDefined();
    const { deps } = exportDeps();
    expect(await codeOf(requestOrgExport(support, deps))).toBe("FORBIDDEN");
    expect(await codeOf(listOrgExports(support, deps))).toBe("FORBIDDEN");
  });

  // AC3
  it("succeeds in grace, read_only and closed, never ORG_READ_ONLY", async () => {
    for (const [label, values] of [
      ["grace", { status: "trialing", trialEndsAt: new Date(Date.now() - 86_400_000) }],
      ["read_only", { status: "read_only" }],
      ["closed", { status: "closed" }],
    ] as const) {
      const org = await newOrg(`req-${label}`);
      await setSubscription(org, values);
      const ctx = await ctxOf(org.ownerId, org.slug);
      expect(ctx.subscriptionStatus).toBe(label);
      const { deps } = exportDeps({ clock: fakeClock(new Date()) });
      expect(await requestOrgExport(ctx, deps), label).toMatchObject({ status: "ready" });
    }
  });

  // AC3
  it("returns the running export to a second request, and stores one row", async () => {
    const org = await newOrg("req-running");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const real = storage();
    const slow: FileStorage = {
      ...real,
      writeObject: async (key, type) => {
        await held;
        return real.writeObject(key, type);
      },
    };
    const { deps } = exportDeps({ storage: slow });
    const first = requestOrgExport(org.ownerCtx, deps);
    // Wait until the first request has stored its running row.
    for (let i = 0; i < 100; i++) {
      const { rows } = await admin.query(
        `select 1 from org_exports where org_id = $1 and status = 'running'`,
        [org.orgId],
      );
      if (rows.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const second = await requestOrgExport(org.ownerCtx, deps);
    expect(second.status).toBe("running");
    release();
    const done = await first;
    expect(done.status).toBe("ready");
    expect(second.exportId).toBe(done.exportId);
    const { rows } = await admin.query(`select 1 from org_exports where org_id = $1`, [org.orgId]);
    expect(rows).toHaveLength(1);
  });

  // AC3
  it("refuses request number ORG_EXPORT_MAX_PER_DAY + 1 within 24 hours, then allows it again", async () => {
    const org = await newOrg("req-cap");
    const limits = { ...LIMITS, ORG_EXPORT_MAX_PER_DAY: 2 };
    const { deps, clock } = exportDeps({ limits });
    await requestOrgExport(org.ownerCtx, deps);
    clock.advance(60_000);
    await requestOrgExport(org.ownerCtx, deps);
    clock.advance(60_000);
    expect(await codeOf(requestOrgExport(org.ownerCtx, deps))).toBe("RATE_LIMITED");
    const { rows } = await admin.query(`select 1 from org_exports where org_id = $1`, [org.orgId]);
    expect(rows).toHaveLength(2);
    // The first request leaves the 24 hour window.
    clock.advance(86_400_000 - 120_000 + 1);
    expect(await requestOrgExport(org.ownerCtx, deps)).toMatchObject({ status: "ready" });
  });

  // AC3
  it("refuses more than ORG_EXPORT_MAX_ROWS with TOO_MANY_ROWS and leaves nothing behind", async () => {
    const org = await newOrg("req-rows");
    const { deps } = exportDeps({ limits: { ...LIMITS, ORG_EXPORT_MAX_ROWS: 1 } });
    expect(await codeOf(requestOrgExport(org.ownerCtx, deps))).toBe("TOO_MANY_ROWS");
    const { rows } = await admin.query(`select 1 from org_exports where org_id = $1`, [org.orgId]);
    expect(rows).toHaveLength(0);
    expect(await objectsOf(org.orgId)).toEqual([]);
    // Exactly at the limit is allowed (rows above it are refused).
    const rowsNow = await withTenant(org, (tx) => countOrgRows(tx, org.orgId), database);
    const exact = exportDeps({ limits: { ...LIMITS, ORG_EXPORT_MAX_ROWS: rowsNow } });
    expect(await requestOrgExport(org.ownerCtx, exact.deps)).toMatchObject({ status: "ready" });
  });

  // AC3
  it("marks a budget overrun failed (timeout), leaves no object, and audits it", async () => {
    const org = await newOrg("req-timeout");
    const clock = fakeClock("2026-12-07T10:00:00Z");
    const real = storage();
    const overrun: FileStorage = {
      ...real,
      writeObject: async (key, type) => {
        const writer = await real.writeObject(key, type);
        return {
          ...writer,
          // The clock jumps past the 40 s budget once the first bytes are written.
          write: async (chunk) => {
            await writer.write(chunk);
            clock.advance(41_000);
          },
        };
      },
    };
    const { deps } = exportDeps({ clock, storage: overrun });
    const result = await requestOrgExport(org.ownerCtx, deps);
    expect(result).toMatchObject({ status: "failed", failureReason: "timeout" });
    const row = await rowOf(result.exportId);
    expect(row).toMatchObject({ status: "failed", failure_reason: "timeout", storage_key: null });
    expect(await objectsOf(org.orgId)).toEqual([]);
    expect(await auditOf(org.orgId, result.exportId)).toEqual([
      "org_export.requested",
      "org_export.failed",
    ]);
  });

  // AC3
  it("leaves no object when storage fails, and a failed export doesn't block the next", async () => {
    const org = await newOrg("req-storage");
    const real = storage();
    const broken: FileStorage = {
      ...real,
      writeObject: async (key, type) => {
        const writer = await real.writeObject(key, type);
        return {
          ...writer,
          write: async () => {
            throw new Error("disk full");
          },
        };
      },
    };
    const failed = await requestOrgExport(org.ownerCtx, exportDeps({ storage: broken }).deps);
    expect(failed).toMatchObject({ status: "failed", failureReason: "internal" });
    expect(await objectsOf(org.orgId)).toEqual([]);
    expect(await requestOrgExport(org.ownerCtx, exportDeps().deps)).toMatchObject({
      status: "ready",
    });
  });

  // AC3
  it("doesn't let a running row older than twice the budget block a new request", async () => {
    const org = await newOrg("req-stale");
    const { deps, clock } = exportDeps();
    const stale = await withTenant(
      org,
      async (tx) => {
        const [row] = await tx
          .insert(orgExportsTable)
          .values({
            orgId: org.orgId,
            requestedBy: org.ownerId,
            startedAt: new Date(clock.now().getTime() - 80_001),
          })
          .returning({ id: orgExportsTable.id });
        return row!.id;
      },
      database,
    );
    const listed = await listOrgExports(org.ownerCtx, deps);
    expect(listed[0]).toMatchObject({ id: stale, status: "failed", failureReason: "stale" });
    const result = await requestOrgExport(org.ownerCtx, deps);
    expect(result).toMatchObject({ status: "ready" });
    expect(result.exportId).not.toBe(stale);
    expect(await rowOf(stale)).toMatchObject({ status: "failed", failure_reason: "stale" });
    expect(await auditOf(org.orgId, stale)).toEqual(["org_export.failed"]);
  });

  // AC3
  it("doesn't treat a running row exactly twice the budget old as stale", async () => {
    const org = await newOrg("req-fresh");
    const { deps, clock } = exportDeps();
    const running = await withTenant(
      org,
      async (tx) => {
        const [row] = await tx
          .insert(orgExportsTable)
          .values({
            orgId: org.orgId,
            requestedBy: org.ownerId,
            startedAt: new Date(clock.now().getTime() - 80_000),
          })
          .returning({ id: orgExportsTable.id });
        return row!.id;
      },
      database,
    );
    expect(await requestOrgExport(org.ownerCtx, deps)).toMatchObject({
      exportId: running,
      status: "running",
    });
  });

  // AC3 (spec "Download": expired archives are deleted at the owner's next request)
  it("deletes an expired archive's object at the next request", async () => {
    const org = await newOrg("req-expire");
    const { deps, clock } = exportDeps();
    const first = await requestOrgExport(org.ownerCtx, deps);
    const key = (await rowOf(first.exportId)).storage_key!;
    expect((await storage().readHead(key, 1)).exists).toBe(true);
    clock.advance(7 * 86_400_000 + 1000);
    const second = await requestOrgExport(org.ownerCtx, deps);
    expect(second.status).toBe("ready");
    expect((await storage().readHead(key, 1)).exists).toBe(false);
    expect(await rowOf(first.exportId)).toMatchObject({ status: "purged" });
    expect((await rowOf(second.exportId)).status).toBe("ready");
  });

  it("lists the latest exports with whether each can still be downloaded", async () => {
    const org = await newOrg("req-list");
    const { deps, clock } = exportDeps();
    const first = await requestOrgExport(org.ownerCtx, deps);
    let listed = await listOrgExports(org.ownerCtx, deps);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: first.exportId, status: "ready", downloadable: true });
    expect(listed[0]!.rows).toBeGreaterThan(0);
    clock.advance(7 * 86_400_000);
    listed = await listOrgExports(org.ownerCtx, deps);
    expect(listed[0]).toMatchObject({ downloadable: false });
  });
});
