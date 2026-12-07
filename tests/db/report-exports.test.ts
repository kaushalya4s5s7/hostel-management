import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import ExcelJS from "exceljs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import { financeLines, financeReport } from "@/server/reports/finance";
import { createLocalStorage } from "@/server/files/local";
import { runJobs } from "@/server/jobs";
import {
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_MODE_LABELS,
  listExpenses,
  recordExpense,
} from "@/server/expenses";
import {
  CATALOGUE,
  listArrivals,
  listDepartures,
  listOccupancy,
  listOverdue,
  listTickets,
  listVacancy,
  REPORTS,
  requestExport,
  type ReportName,
} from "@/server/reports";
import { auditRows } from "../support/allocation";
import { parseCsv } from "../support/csv-parse";
import { codeOf, database, newStaff, pool, type Org } from "../support/inventory";
import {
  addInvoice,
  addTicket,
  newProperty,
  placeHold,
  placeStay,
  reportClock,
  reportOrg,
  setCondition,
} from "../support/reports";

/**
 * Report exports against the real database and the local storage backend
 * (dashboard-and-reports-04): AC13 (every report in every format has exactly the drill-down's
 * rows, formulas escaped, paise as rupees) and AC14 (the refusals, idempotency, rollback and a
 * requester who loses their role before the job runs).
 */
afterAll(() => pool.end());

const clock = reportClock();
const services = { exportLimits: { EXPORT_MAX_ROWS: 250_000, EXPORT_PDF_MAX_ROWS: 2000 } } as {
  storage: ReturnType<typeof createLocalStorage>;
  exportLimits: { EXPORT_MAX_ROWS: number; EXPORT_PDF_MAX_ROWS: number };
};
const limits = {
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  DASHBOARD_WINDOW_DAYS: 7,
  JOB_MAX_ATTEMPTS: 5,
  JOB_BATCH_SECONDS: 40,
  JOB_KICK_SECONDS: 10,
  EXPORT_MAX_ROWS: 250_000,
  EXPORT_PDF_MAX_ROWS: 2000,
  EXPORT_KEEP_DAYS: 7,
};
let dir: string;
const deps = () => ({ database, clock, limits, services });

let org: Org;
let other: Org;
let p1: Awaited<ReturnType<typeof newProperty>>;
let p2: Awaited<ReturnType<typeof newProperty>>;
const FORMULA = '=HYPERLINK("https://evil.example","x")';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hostel-report-exports-"));
  services.storage = createLocalStorage({
    dir,
    secret: "test-only-secret-0123456789abcdef-report-exports",
  });
  org = await reportOrg("rexp");
  other = await reportOrg("rexp-other");
  p1 = await newProperty(org, "RX-1", 8);
  p2 = await newProperty(org, "RX-2", 8);
  for (const [property, n] of [
    [p1, 3],
    [p2, 2],
  ] as const) {
    for (let i = 0; i < n; i += 1) {
      const { residentId } = await placeStay(org, {
        propertyId: property.propertyId,
        bedId: property.bedIds[i]!,
        from: "2026-12-01",
      });
      await addInvoice(org, {
        propertyId: property.propertyId,
        residentId,
        number: `INV-X-${property.propertyId.slice(0, 4)}-${i}`,
        dueDate: `2027-01-0${1 + i}`,
        totalPaise: i === 0 ? 123_456 : 50_000,
      });
    }
    await placeStay(org, {
      propertyId: property.propertyId,
      bedId: property.bedIds[5]!,
      from: "2027-01-12",
      expected: true,
    });
    await placeHold(org, {
      propertyId: property.propertyId,
      bedId: property.bedIds[6]!,
      expiresAt: "2027-01-11T00:00:00Z",
    });
    await setCondition(org, property.bedIds[7]!, "maintenance");
    await addTicket(org, { propertyId: property.propertyId, priority: "high", title: FORMULA });
    await addTicket(org, {
      propertyId: property.propertyId,
      priority: "low",
      title: 'Door, "stuck"',
    });
  }
  // AC20: one notice per property, so `departures` has rows (one of them late).
  await withTenant(
    org,
    (tx) =>
      tx.execute(sql`
        insert into notices (org_id, property_id, stay_id, resident_id, submitted_at, submitted_by,
                             submitted_role, computed_exit_date, original, idempotency_key)
        select distinct on (s.property_id) s.org_id, s.property_id, s.id, s.resident_id, now(),
               ${org.ownerCtx.userId}, 'owner',
               case when s.property_id = ${p1.propertyId} then '2027-01-05'::date else '2027-01-12'::date end,
               '{}'::jsonb, gen_random_uuid()::text
          from stays s
         where s.org_id = ${org.orgId} and s.kind = 'stay' and s.status = 'active'
           and s.checked_in_at is not null
         order by s.property_id, s.id`),
    database,
  );
  const record = (propertyId: string, vendor: string, amountPaise: number, spentOn: string) =>
    recordExpense(
      org.ownerCtx,
      {
        propertyId,
        category: "repairs",
        vendor,
        amountPaise,
        spentOn,
        mode: "upi",
        description: "Line, with comma",
        idempotencyKey: randomUUID(),
      },
      { database, clock },
    );
  await record(p1.propertyId, FORMULA, 123_456, "2027-01-05");
  await record(p2.propertyId, "Plain Vendor", 5_000, "2027-01-06");
});

/** Requests an export and returns its row (the kick runs the job at once). */
async function exportOf(
  ctx: Parameters<typeof requestExport>[0],
  report: ReportName,
  format: "csv" | "xlsx" | "pdf",
  filters: Record<string, unknown> = {},
) {
  const requested = await requestExport(
    ctx,
    { report, format, filters, idempotencyKey: randomUUID() },
    deps(),
  );
  const [row] = await withTenant(
    ctx,
    async (tx) =>
      (
        await tx.execute<{
          status: string;
          failure_reason: string | null;
          row_count: number | null;
          storage_key: string | null;
          size_bytes: string | null;
        }>(
          sql`select status, failure_reason, row_count, storage_key, size_bytes::text
                from report_exports where id = ${requested.exportId}`,
        )
      ).rows,
    database,
  );
  return { ...requested, ...row! };
}

const bytesOf = async (key: string) => new Uint8Array(await readFile(join(dir, key)));

/**
 * The rows of the drill-down itself: every page of the report's list function (`listOccupancy`,
 * ...), mapped to the export's cells here, independently of the export code.
 */
async function expectedCells(
  ctx: Parameters<typeof requestExport>[0],
  report: ReportName,
  filters: Record<string, unknown>,
): Promise<(string | number | null)[][]> {
  const d = { database, clock, limits: { ...limits, PAGE_SIZE: 100 } };
  const out: (string | number | null)[][] = [];
  if (report === "finance") {
    // AC24: one row per figure of the report page, for the same filters.
    return financeLines(await financeReport(ctx, filters, d)).map((l) => [
      l.section,
      l.line,
      l.paise,
    ]);
  }
  for (let page = 1; page < 50; page += 1) {
    const input = { ...filters, page } as never;
    let rows: (string | number | null)[][];
    if (report === "occupancy") {
      rows = (await listOccupancy(ctx, input, d)).rows.map((r) => [
        r.propertyName,
        r.roomNumber,
        r.bedCode,
        r.residentName,
        r.checkedInOn,
      ]);
    } else if (report === "vacancy") {
      rows = (await listVacancy(ctx, input, d)).rows.map((r) => [
        r.propertyName,
        r.roomNumber,
        r.bedCode,
        r.roomTypeName,
        r.monthlyPaise,
      ]);
    } else if (report === "arrivals") {
      rows = (await listArrivals(ctx, input, d)).rows.map((r) => [
        r.propertyName,
        `${r.roomNumber} / ${r.bedCode}`,
        r.residentName,
        r.startDate,
        r.late ? "Yes" : "No",
      ]);
    } else if (report === "departures") {
      // AC20
      rows = (await listDepartures(ctx, input, d)).rows.map((r) => [
        r.propertyName,
        `${r.roomNumber} / ${r.bedCode}`,
        r.residentName,
        r.exitDate,
        r.late ? "Yes" : "No",
      ]);
    } else if (report === "overdue") {
      rows = (await listOverdue(ctx, input, d)).rows.map((r) => [
        r.number,
        r.residentName,
        r.propertyName,
        r.dueDate,
        r.daysOverdue,
        r.amountDuePaise,
      ]);
    } else if (report === "tickets") {
      const label = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace("_", " ");
      rows = (await listTickets(ctx, input, d)).rows.map((r) => [
        r.propertyName,
        r.title,
        label(r.priority),
        label(r.status),
        r.assigneeName ?? "Unassigned",
        r.openedOn,
        r.ageDays,
      ]);
    } else {
      rows = (await listExpenses(ctx, input, d)).rows.map((r) => [
        r.spentOn,
        r.propertyName,
        EXPENSE_CATEGORY_LABELS[r.category],
        r.vendor,
        r.amountPaise,
        EXPENSE_MODE_LABELS[r.mode],
        r.description,
        r.receiptDocumentId ? "Yes" : "No",
        r.voided ? "Yes" : "No",
        r.voidReason,
      ]);
    }
    if (rows.length === 0) break;
    out.push(...rows);
  }
  return out;
}

/** Text a PDF draws: every Flate stream inflated, `(…) Tj` strings and hex strings decoded. */
function pdfText(bytes: Uint8Array): string {
  const buffer = Buffer.from(bytes);
  let out = "";
  let at = 0;
  for (;;) {
    const start = buffer.indexOf("stream", at);
    if (start < 0) break;
    const end = buffer.indexOf("endstream", start);
    const body = buffer.subarray(start + 6, end).subarray(buffer[start + 6] === 13 ? 2 : 1);
    try {
      out += inflateSync(body).toString("latin1");
    } catch {
      out += body.toString("latin1");
    }
    at = end + 9;
  }
  const strings = [...out.matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((m) => m[1]!);
  const hex = [...out.matchAll(/<([0-9a-fA-F]+)>/g)].map((m) =>
    Buffer.from(m[1]!, "hex").toString("latin1"),
  );
  return [...strings, ...hex].join("");
}

describe("every report in every format (AC13)", () => {
  const FORMATS = ["csv", "xlsx", "pdf"] as const;

  it.each(
    REPORTS.flatMap((report) =>
      FORMATS.flatMap((format) =>
        [false, true].map((filtered) => [report, format, filtered] as const),
      ),
    ),
  )(
    "%s as %s (property filter: %s) has exactly the list's rows",
    async (report, format, filtered) => {
      const filters = {
        ...(report === "arrivals" || report === "departures" ? { window: 7 } : {}),
        ...(report === "finance" ? { from: "2027-01-01", to: "2027-01-31" } : {}),
        ...(filtered ? { propertyId: p1.propertyId } : {}),
      };
      const result = await exportOf(org.ownerCtx, report, format, filters);
      expect(result).toMatchObject({ status: "ready", failure_reason: null, existing: false });
      const expected = await expectedCells(org.ownerCtx, report, filters);
      expect(expected.length).toBeGreaterThan(0);
      expect(result.row_count).toBe(expected.length);
      const bytes = await bytesOf(result.storage_key!);
      expect(Number(result.size_bytes)).toBe(bytes.length);
      const headers = CATALOGUE[report].columns.map((column) => column.header);

      if (format === "csv") {
        const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
        expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
        const rows = parseCsv(text);
        expect(rows[0]).toEqual(headers);
        expect(rows).toHaveLength(expected.length + 1);
        const wanted = expected.map((cells) =>
          cells.map((cell, i) => {
            const column = CATALOGUE[report].columns[i]!;
            if (cell === null) return "";
            if (column.type === "money") {
              // Whole paise as rupees with two decimals; a negative amount keeps its sign.
              const paise = Math.abs(Number(cell));
              const sign = Number(cell) < 0 ? "-" : "";
              return `${sign}${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
            }
            const asText = String(cell);
            return /^[=+\-@\t\r]/.test(asText) ? `'${asText}` : asText;
          }),
        );
        expect(rows.slice(1)).toEqual(wanted);
      } else if (format === "xlsx") {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(bytes as never);
        const sheet = workbook.worksheets[0]!;
        expect(sheet.name).toBe(CATALOGUE[report].title);
        expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
        expect(sheet.getRow(1).font?.bold).toBe(true);
        expect(sheet.rowCount).toBe(expected.length + 1);
        expected.forEach((cells, r) => {
          cells.forEach((cell, i) => {
            const column = CATALOGUE[report].columns[i]!;
            const got = sheet.getRow(r + 2).getCell(i + 1).value;
            if (cell === null) expect(got ?? null).toBeNull();
            else if (column.type === "money") expect(got).toBe(Number(cell) / 100);
            else if (column.type === "int") expect(got).toBe(Number(cell));
            else if (column.type === "date") {
              expect((got as Date).toISOString().slice(0, 10)).toBe(String(cell));
            } else {
              const asText = String(cell);
              expect(got).toBe(/^[=+\-@\t\r]/.test(asText) ? `'${asText}` : asText);
            }
          });
        });
      } else {
        expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
        const text = pdfText(bytes);
        expect(text).toContain(CATALOGUE[report].title);
        expect(text).toContain(`${expected.length} ${expected.length === 1 ? "row" : "rows"}`);
        // The filters in words, and none of the other property's rows.
        expect(text).toContain(filtered ? "One property" : "All properties");
        if (filtered) {
          const other = await expectedCells(org.ownerCtx, report, {
            ...filters,
            propertyId: p2.propertyId,
          });
          const firstOther = other
            .map((cells) => String(cells[0]))
            .find((v) => v && !expected.some((e) => String(e[0]) === v));
          if (firstOther && firstOther.length > 3) expect(text).not.toContain(firstOther);
        }
        expect(text).toContain("As of");
      }
    },
  );

  // AC13
  it("writes a formula-leading vendor and ticket title escaped in CSV and Excel", async () => {
    for (const [report, format] of [
      ["expenses", "csv"],
      ["tickets", "csv"],
      ["expenses", "xlsx"],
    ] as const) {
      const result = await exportOf(org.ownerCtx, report, format);
      const bytes = await bytesOf(result.storage_key!);
      if (format === "csv") {
        const cells = parseCsv(new TextDecoder().decode(bytes)).flat();
        expect(cells).toContain(`'${FORMULA}`);
        expect(cells).not.toContain(FORMULA);
      } else {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(bytes as never);
        const values: unknown[] = [];
        workbook.worksheets[0]!.eachRow((row) => values.push(...(row.values as unknown[])));
        expect(values).toContain(`'${FORMULA}`);
        expect(values).not.toContain(FORMULA);
      }
    }
  });

  // AC13
  it("shows 123456 paise as 1234.56 and applies the filters of the list", async () => {
    const result = await exportOf(org.ownerCtx, "expenses", "csv", { propertyId: p1.propertyId });
    const rows = parseCsv(new TextDecoder().decode(await bytesOf(result.storage_key!)));
    expect(rows).toHaveLength(2);
    expect(rows[1]![4]).toBe("1234.56");
    expect(result.row_count).toBe(1);
    const empty = await exportOf(org.ownerCtx, "expenses", "csv", { category: "food" });
    expect(empty).toMatchObject({ status: "ready", row_count: 0 });
    expect(parseCsv(new TextDecoder().decode(await bytesOf(empty.storage_key!)))).toHaveLength(1);
  });
});

describe("requestExport rules (AC14)", () => {
  const request = (
    ctx: Parameters<typeof requestExport>[0],
    report: ReportName,
    extra: {
      format?: "csv" | "xlsx" | "pdf";
      filters?: Record<string, unknown>;
      key?: string;
    } = {},
    override = deps(),
  ) =>
    requestExport(
      ctx,
      {
        report,
        format: extra.format ?? "csv",
        filters: extra.filters ?? {},
        idempotencyKey: extra.key ?? randomUUID(),
      },
      override,
    );
  const countOf = async (table: string, where = sql`true`) =>
    withTenant(
      org,
      async (tx) =>
        Number(
          (
            await tx.execute<{ n: string }>(
              sql`select count(*)::text as n from ${sql.identifier(table)} where ${where}`,
            )
          ).rows[0]!.n,
        ),
      database,
    );

  // AC14
  it("is FORBIDDEN for a warden on overdue and expenses, an admin on expenses and maintenance on anything", async () => {
    const warden = await newStaff(org, "warden");
    const admin = await newStaff(org, "admin");
    const maintenance = await newStaff(org, "maintenance");
    const before = await countOf("report_exports");
    expect(await codeOf(request(warden.ctx, "overdue"))).toBe("FORBIDDEN");
    expect(await codeOf(request(warden.ctx, "expenses"))).toBe("FORBIDDEN");
    expect(await codeOf(request(admin.ctx, "expenses"))).toBe("FORBIDDEN");
    expect(await codeOf(request(maintenance.ctx, "occupancy"))).toBe("FORBIDDEN");
    expect(await codeOf(request(warden.ctx, "occupancy"))).toBe("ok");
    expect(await codeOf(request(admin.ctx, "overdue"))).toBe("ok");
    expect(await countOf("report_exports")).toBe(before + 2);
  });

  // AC14
  it("answers NOT_FOUND for a property filter outside the scope or in another organisation", async () => {
    const warden = await newStaff(org, "warden", [p1.propertyId]);
    expect(
      await codeOf(request(warden.ctx, "occupancy", { filters: { propertyId: p2.propertyId } })),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(request(org.ownerCtx, "occupancy", { filters: { propertyId: randomUUID() } })),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        request(other.ownerCtx, "occupancy", { filters: { propertyId: p1.propertyId } }),
      ),
    ).toBe("NOT_FOUND");
  });

  // AC14
  it("refuses too many rows, and a PDF above its own cap, writing no row, job or audit", async () => {
    const counts = async () => [
      await countOf("report_exports"),
      await countOf("jobs", sql`type = 'report.export'`),
      await countOf("audit_log", sql`action = 'report_export.requested'`),
    ];
    const before = await counts();
    const low = { ...services, exportLimits: { EXPORT_MAX_ROWS: 2, EXPORT_PDF_MAX_ROWS: 1 } };
    const tight = {
      ...deps(),
      limits: { ...limits, EXPORT_MAX_ROWS: 2, EXPORT_PDF_MAX_ROWS: 1 },
      services: low,
    };
    expect(await codeOf(request(org.ownerCtx, "overdue", {}, tight))).toBe("TOO_MANY_ROWS");
    const roomy = { ...tight, limits: { ...tight.limits, EXPORT_MAX_ROWS: 1000 } };
    await expect(request(org.ownerCtx, "overdue", { format: "pdf" }, roomy)).rejects.toThrow(
      "Use CSV or Excel for this many rows.",
    );
    expect(await counts()).toEqual(before);
  });

  // AC14
  it("returns one export, one job and one audit row for the same idempotency key", async () => {
    const key = randomUUID();
    const first = await request(org.ownerCtx, "vacancy", { key });
    const again = await request(org.ownerCtx, "vacancy", { key });
    expect(again).toMatchObject({ exportId: first.exportId, existing: true });
    expect(await countOf("report_exports", sql`idempotency_key = ${key}`)).toBe(1);
    expect(await countOf("jobs", sql`dedup_key = ${`report_export:${first.exportId}`}`)).toBe(1);
    expect(await auditRows(org, "report_export.requested", first.exportId)).toHaveLength(1);
    const raced = randomUUID();
    const [a, b] = await Promise.all([
      request(org.ownerCtx, "vacancy", { key: raced }),
      request(org.ownerCtx, "vacancy", { key: raced }),
    ]);
    expect(a.exportId).toBe(b.exportId);
    expect(await countOf("report_exports", sql`idempotency_key = ${raced}`)).toBe(1);
  });

  // AC14
  it("keeps the allow-listed filters, the scope and the audit payload free of names", async () => {
    const result = await request(org.ownerCtx, "expenses", {
      filters: { propertyId: p1.propertyId, category: "repairs" },
    });
    const [audit] = await auditRows(org, "report_export.requested", result.exportId);
    expect(audit!.after).toMatchObject({
      report: "expenses",
      format: "csv",
      filters: { propertyId: p1.propertyId, category: "repairs", scope: [p1.propertyId] },
    });
    expect(JSON.stringify(audit!.after)).not.toContain("Plain Vendor");
  });

  // AC14
  it("rejects an unknown filter and an unknown report with a validation error", async () => {
    await expect(request(org.ownerCtx, "occupancy", { filters: { bogus: 1 } })).rejects.toThrow();
    await expect(request(org.ownerCtx, "nonsense" as ReportName)).rejects.toThrow();
  });

  // AC14
  it("is allowed in a read-only organisation and refused for a support context", async () => {
    const lapsed = await reportOrg("rexp-ro");
    const property = await newProperty(lapsed, "RO-1", 2);
    const { setSubscription } = await import("../support/inventory");
    await setSubscription(lapsed, { status: "read_only", currentPeriodEnd: new Date(0) });
    const { ctxOf } = await import("../support/inventory");
    const ctx = await ctxOf(lapsed.ownerId, lapsed.slug);
    expect(ctx.subscriptionStatus).toBe("read_only");
    const result = await exportOf(ctx, "occupancy", "csv");
    expect(result.status).toBe("ready");
    void property;
    const { supportCtx } = await import("../support/reports");
    const operator = await supportCtx(org);
    expect(await codeOf(request(operator, "occupancy"))).toBe("FORBIDDEN");
  });

  // AC14
  it("leaves no export row or job behind when the request rolls back", async () => {
    const before = [
      await countOf("report_exports"),
      await countOf("jobs", sql`type = 'report.export'`),
    ];
    // A job that violates its own check fails after the export row is inserted.
    const broken = { ...deps(), limits: { ...limits, JOB_MAX_ATTEMPTS: -1 } };
    await expect(request(org.ownerCtx, "occupancy", {}, broken)).rejects.toThrow();
    expect([
      await countOf("report_exports"),
      await countOf("jobs", sql`type = 'report.export'`),
    ]).toEqual(before);
  });

  // AC14
  it("ends failed/forbidden with nothing stored when the requester loses their role before the job runs", async () => {
    const staff = await newStaff(org, "warden");
    const requested = await queuedExport(staff.ctx);
    await withTenant(
      org,
      (tx) =>
        tx.execute(
          sql`update memberships set role = 'maintenance' where id = ${staff.membershipId}`,
        ),
      database,
    );
    const before = (await readdir(dir, { recursive: true })).length;
    await runJobs({
      budgetMs: 30_000,
      orgId: org.orgId,
      only: [requested.jobId],
      clock,
      database,
      limits,
      services,
    });
    const [row] = await withTenant(
      org,
      async (tx) =>
        (
          await tx.execute<{ status: string; failure_reason: string; storage_key: string | null }>(
            sql`select status, failure_reason, storage_key from report_exports where id = ${requested.exportId}`,
          )
        ).rows,
      database,
    );
    expect(row).toMatchObject({ status: "failed", failure_reason: "forbidden", storage_key: null });
    expect((await readdir(dir, { recursive: true })).length).toBe(before);
  });

  /** An export row and its job, queued and not kicked (the job is the one the request writes). */
  async function queuedExport(ctx: Parameters<typeof requestExport>[0]) {
    return withTenant(
      org,
      async (tx) => {
        const [r] = (
          await tx.execute<{ id: string }>(sql`
            insert into report_exports (org_id, requested_by, report, format, filters, as_of,
                                        idempotency_key)
            values (${org.orgId}, ${ctx.userId}, 'occupancy', 'csv',
                    ${JSON.stringify({ scope: "all" })}::jsonb, now(), ${randomUUID()})
            returning id`)
        ).rows;
        const [j] = (
          await tx.execute<{ id: string }>(sql`
            insert into jobs (org_id, type, payload, max_attempts)
            values (${org.orgId}, 'report.export', ${JSON.stringify({ exportId: r!.id })}::jsonb, 5)
            returning id`)
        ).rows;
        return { exportId: r!.id, jobId: j!.id };
      },
      database,
    );
  }
});
