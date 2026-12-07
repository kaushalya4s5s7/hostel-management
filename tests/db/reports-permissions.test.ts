import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/server/db/tenant";
import {
  authorizeExpenseReceiptDownload,
  confirmExpenseReceiptUpload,
  listExpenses,
  recordExpense,
  requestExpenseReceiptUpload,
  voidExpense,
} from "@/server/expenses";
import { createLocalStorage } from "@/server/files/local";
import {
  authorizeExportDownload,
  commandCentre,
  listOccupancy,
  listOverdue,
  listOwnExports,
  requestExport,
} from "@/server/reports";
import { codeOf, ctxOf, database, setSubscription, pool, type Org } from "../support/inventory";
import {
  addInvoice,
  newProperty,
  placeStay,
  reportClock,
  reportOrg,
  supportCtx,
} from "../support/reports";

/**
 * Read-only organisations and support operators (dashboard-and-reports-05, AC16): reading,
 * exporting and downloading keep working when the plan has lapsed; expense writes are refused
 * with ORG_READ_ONLY and write nothing; a support operator sees what their view permissions
 * allow and nothing more.
 */
afterAll(() => pool.end());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const clock = reportClock();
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
  MAX_UPLOAD_BYTES: 1000,
};
let storage: ReturnType<typeof createLocalStorage>;
const deps = () => ({
  database,
  clock,
  storage,
  limits,
  services: { storage, exportLimits: limits },
});

let org: Org;
let propertyId: string;
let expenseId: string;
let receiptId: string;
let pendingId: string;

async function counts() {
  return withTenant(
    org,
    async (tx) =>
      (
        await tx.execute<Record<string, number>>(sql`select
          (select count(*)::int from expenses) as expenses,
          (select count(*)::int from report_exports) as report_exports,
          (select count(*)::int from documents) as documents,
          (select count(*)::int from audit_log where action like 'expense.%') as expense_audit`)
      ).rows[0]!,
    database,
  );
}

beforeAll(async () => {
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-reports-perm-")),
    secret: "test-only-secret-0123456789abcdef-reports-permissions",
  });
  org = await reportOrg("rperm");
  const property = await newProperty(org, "RP-1", 4);
  propertyId = property.propertyId;
  const { residentId } = await placeStay(org, {
    propertyId,
    bedId: property.bedIds[0]!,
    from: "2026-12-01",
  });
  await addInvoice(org, {
    propertyId,
    residentId,
    number: "INV-RP-1",
    dueDate: "2027-01-02",
    totalPaise: 100_000,
  });
  const owner = org.ownerCtx;
  expenseId = (
    await recordExpense(
      owner,
      {
        propertyId,
        category: "repairs",
        vendor: "Perm Vendor",
        amountPaise: 20_000,
        spentOn: "2027-01-05",
        mode: "cash",
        idempotencyKey: randomUUID(),
      },
      deps(),
    )
  ).expenseId;
  const upload = await requestExpenseReceiptUpload(
    owner,
    { expenseId, fileName: "r.png", contentType: "image/png", sizeBytes: PNG.length },
    deps(),
  );
  await storage.acceptUpload(upload.upload.fields.token!, "image/png", PNG);
  await confirmExpenseReceiptUpload(owner, { documentId: upload.documentId }, deps());
  receiptId = upload.documentId;
  const second = (
    await recordExpense(
      owner,
      {
        propertyId,
        category: "food",
        vendor: "Second Vendor",
        amountPaise: 5_000,
        spentOn: "2027-01-06",
        mode: "upi",
        idempotencyKey: randomUUID(),
      },
      deps(),
    )
  ).expenseId;
  pendingId = (
    await requestExpenseReceiptUpload(
      owner,
      { expenseId: second, fileName: "p.png", contentType: "image/png", sizeBytes: 10 },
      deps(),
    )
  ).documentId;
});

describe("a read-only organisation (AC16)", () => {
  let ctx: Awaited<ReturnType<typeof ctxOf>>;
  beforeAll(async () => {
    await setSubscription(org, { status: "read_only", currentPeriodEnd: new Date(0) });
    ctx = await ctxOf(org.ownerId, org.slug);
    expect(ctx.subscriptionStatus).toBe("read_only");
  });

  // AC16
  it("still shows the command centre and every list", async () => {
    const centre = await commandCentre(ctx, {}, deps());
    expect(Object.keys(centre.metrics).sort()).toEqual([
      "arrivals",
      "departures",
      "occupancy",
      "overdue",
      "tickets",
      "vacancy",
    ]);
    expect((await listOccupancy(ctx, {}, deps())).total).toBe(1);
    expect((await listOverdue(ctx, {}, deps())).total).toBe(1);
    expect((await listExpenses(ctx, {}, deps())).total).toBe(2);
  });

  // AC16
  it("still serves a receipt, requests and runs an export, and downloads it", async () => {
    const receipt = await authorizeExpenseReceiptDownload(ctx, receiptId, deps());
    expect(receipt.url).toContain("token=");
    const requested = await requestExport(
      ctx,
      { report: "expenses", format: "xlsx", filters: {}, idempotencyKey: randomUUID() },
      deps(),
    );
    const own = await listOwnExports(ctx, {}, deps());
    expect(own.rows.find((row) => row.id === requested.exportId)).toMatchObject({
      status: "ready",
      downloadable: true,
    });
    const download = await authorizeExportDownload(ctx, requested.exportId, deps());
    expect(download.status).toBe("ready");
  });

  // AC16
  it("refuses every expense write with ORG_READ_ONLY and writes nothing", async () => {
    const before = await counts();
    expect(
      await codeOf(
        recordExpense(
          ctx,
          {
            propertyId,
            category: "food",
            vendor: "Late",
            amountPaise: 100,
            spentOn: "2027-01-07",
            mode: "cash",
            idempotencyKey: randomUUID(),
          },
          deps(),
        ),
      ),
    ).toBe("ORG_READ_ONLY");
    expect(await codeOf(voidExpense(ctx, { expenseId, reason: "Late" }, deps()))).toBe(
      "ORG_READ_ONLY",
    );
    expect(
      await codeOf(
        requestExpenseReceiptUpload(
          ctx,
          { expenseId, fileName: "x.png", contentType: "image/png", sizeBytes: 10 },
          deps(),
        ),
      ),
    ).toBe("ORG_READ_ONLY");
    expect(await codeOf(confirmExpenseReceiptUpload(ctx, { documentId: pendingId }, deps()))).toBe(
      "ORG_READ_ONLY",
    );
    const after = await counts();
    // The export above added its own row; nothing else changed.
    expect({ ...after, report_exports: before.report_exports }).toEqual(before);
  });
});

describe("a support operator with an active grant (AC16)", () => {
  it("sees the permitted metrics and lists, never exports or writes", async () => {
    const live = await reportOrg("rperm-support");
    const property = await newProperty(live, "RS-1", 2);
    await placeStay(live, {
      propertyId: property.propertyId,
      bedId: property.bedIds[0]!,
      from: "2026-12-01",
    });
    const operator = await supportCtx(live);
    const centre = await commandCentre(operator, {}, deps());
    expect(Object.keys(centre.metrics).sort()).toEqual([
      "arrivals",
      "departures",
      "occupancy",
      "overdue",
      "vacancy",
    ]);
    expect((await listOccupancy(operator, {}, deps())).total).toBe(1);
    // A support context acts as an admin, whose matrix has no report.finance: no expenses.
    expect(await codeOf(listExpenses(operator, {}, deps()))).toBe("FORBIDDEN");
    expect(
      await codeOf(
        requestExport(
          operator,
          { report: "occupancy", format: "csv", filters: {}, idempotencyKey: randomUUID() },
          deps(),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await codeOf(listOwnExports(operator, {}, deps()))).toBe("FORBIDDEN");
    const write = {
      propertyId: property.propertyId,
      category: "food" as const,
      vendor: "No",
      amountPaise: 100,
      spentOn: "2027-01-07",
      mode: "cash" as const,
      idempotencyKey: randomUUID(),
    };
    expect(await codeOf(recordExpense(operator, write, deps()))).toBe("FORBIDDEN");
    expect(
      await codeOf(voidExpense(operator, { expenseId: randomUUID(), reason: "x" }, deps())),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        requestExpenseReceiptUpload(
          operator,
          { expenseId: randomUUID(), fileName: "x.png", contentType: "image/png", sizeBytes: 10 },
          deps(),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(confirmExpenseReceiptUpload(operator, { documentId: randomUUID() }, deps())),
    ).toBe("FORBIDDEN");
  });
});
