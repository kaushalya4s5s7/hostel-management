import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeClock } from "@/server/adapters/clock";
import { withTenant } from "@/server/db/tenant";
import { countOrgRows, ExportTimeout, writeOrgArchive } from "@/server/export/generate";
import { EXPORT_REGISTRY } from "@/server/export/registry";
import { createLocalStorage } from "@/server/files/local";
import { newStorageKey } from "@/server/files/keys";
import { adminDatabaseUrl } from "../support/database";
import { database } from "../support/inventory";
import { parseCsv } from "../support/csv-parse";
import { seedOrgData, type OrgData } from "../support/org-data";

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
afterAll(() => admin.end());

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
    expect(everything).not.toContain(`idem-${a.canaries.stem}`);
    expect(everything).not.toContain(`hash-${a.canaries.stem}`);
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
