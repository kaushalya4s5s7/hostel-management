import "server-only";
import { deflateSync } from "node:zlib";
import { and, eq } from "drizzle-orm";
import { addDays } from "@/lib/billing/dates";
import { propertyDate } from "@/lib/dates";
import { systemClock, type Clock } from "../adapters/clock";
import type { Database } from "../db/client";
import { documents, expenses, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import { getStorage, newStorageKey, type FileStorage } from "../files";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import type { ExpenseCategory, ExpenseMode } from "./values";

/*
 * Demo expenses for the demo organisation (spec dashboard-and-reports AC18): about ten over the
 * last two months on the demo property, across the categories, one with a small generated PNG as
 * its receipt and one void. Direct inserts under `withTenant`, as app_rw under RLS (no bypass),
 * like the other demo seeds, with no per-row audit. Idempotent: every expense carries a fixed
 * idempotency key and an existing one is left alone, so a second run changes nothing.
 */

export interface DemoReportsSite {
  orgId: string;
  /** The demo owner account, who "recorded" them. */
  recordedByUserId: string;
}

export interface DemoReportsResult {
  expensesCreated: number;
}

interface DemoExpense {
  key: string;
  daysAgo: number;
  category: ExpenseCategory;
  vendor: string;
  description: string | null;
  amountPaise: number;
  mode: ExpenseMode;
  receipt?: true;
  void?: string;
}

const DEMO_EXPENSES: readonly DemoExpense[] = [
  {
    key: "demo-expense-01",
    daysAgo: 55,
    category: "rent_and_lease",
    vendor: "Shah Estates",
    description: "Building rent",
    amountPaise: 8_500_000,
    mode: "bank_transfer",
  },
  {
    key: "demo-expense-02",
    daysAgo: 50,
    category: "salaries",
    vendor: "Staff payroll",
    description: "Warden and cook",
    amountPaise: 4_200_000,
    mode: "bank_transfer",
  },
  {
    key: "demo-expense-03",
    daysAgo: 44,
    category: "utilities",
    vendor: "Bright Power Co",
    description: "Electricity",
    amountPaise: 1_840_000,
    mode: "upi",
  },
  {
    key: "demo-expense-04",
    daysAgo: 38,
    category: "food",
    vendor: "Fresh Mart",
    description: "Groceries for the mess",
    amountPaise: 960_000,
    mode: "cash",
  },
  {
    key: "demo-expense-05",
    daysAgo: 31,
    category: "repairs",
    vendor: "Fix It Plumbing",
    description: "Leaking tap in room 2",
    amountPaise: 145_000,
    mode: "upi",
    receipt: true,
  },
  {
    key: "demo-expense-06",
    daysAgo: 25,
    category: "internet_and_phone",
    vendor: "Swift Broadband",
    description: null,
    amountPaise: 118_000,
    mode: "card",
  },
  {
    key: "demo-expense-07",
    daysAgo: 19,
    category: "supplies",
    vendor: "Clean Co",
    description: "Cleaning supplies",
    amountPaise: 62_500,
    mode: "cash",
  },
  {
    key: "demo-expense-08",
    daysAgo: 12,
    category: "utilities",
    vendor: "City Water Board",
    description: "Water bill",
    amountPaise: 78_000,
    mode: "bank_transfer",
  },
  {
    key: "demo-expense-09",
    daysAgo: 6,
    category: "food",
    vendor: "Fresh Mart",
    description: "Groceries for the mess",
    amountPaise: 1_020_000,
    mode: "cash",
  },
  {
    key: "demo-expense-10",
    daysAgo: 3,
    category: "other",
    vendor: "Fresh Mart",
    description: "Entered twice",
    amountPaise: 1_020_000,
    mode: "cash",
    void: "Duplicate of the earlier groceries entry",
  },
];

/** A valid 8 x 8 grey PNG (a stand-in for a photographed receipt). */
export function demoReceiptPng(): Uint8Array {
  const crc32 = (bytes: Uint8Array) => {
    let crc = ~0;
    for (const byte of bytes) {
      crc ^= byte;
      for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return ~crc >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array(4 + data.length);
    body.set(new TextEncoder().encode(type));
    body.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(body, 4);
    view.setUint32(8 + data.length, crc32(body));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, 8);
  view.setUint32(4, 8);
  header[8] = 8; // bit depth
  header[9] = 0; // greyscale
  const rows = new Uint8Array(8 * 9);
  for (let y = 0; y < 8; y += 1) rows.fill(200 - y * 10, y * 9 + 1, y * 9 + 9);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(rows))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}

export async function seedDemoReports(
  database: Database,
  site: DemoReportsSite,
  clock: Clock = systemClock,
  storage?: FileStorage,
): Promise<DemoReportsResult> {
  const { orgId } = site;
  const [property] = await withTenant(
    { orgId },
    (tx) =>
      tx
        .select({ id: properties.id, timezone: properties.timezone })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE))),
    database,
  );
  if (!property) return { expensesCreated: 0 };
  const today = propertyDate(clock.now(), property.timezone);

  // The receipt object is stored once: a stored receipt is found again by its document.
  const created: { id: string; demo: DemoExpense }[] = [];
  await withTenant(
    { orgId },
    async (tx) => {
      for (const demo of DEMO_EXPENSES) {
        const [row] = await tx
          .insert(expenses)
          .values({
            orgId,
            propertyId: property.id,
            category: demo.category,
            vendor: demo.vendor,
            description: demo.description,
            amountPaise: demo.amountPaise,
            spentOn: addDays(today, -demo.daysAgo),
            mode: demo.mode,
            recordedBy: site.recordedByUserId,
            idempotencyKey: demo.key,
          })
          .onConflictDoNothing()
          .returning({ id: expenses.id });
        if (row) created.push({ id: row.id, demo });
      }
    },
    database,
  );

  for (const { id, demo } of created) {
    if (demo.void) {
      await withTenant(
        { orgId },
        (tx) =>
          tx
            .update(expenses)
            .set({
              voidedAt: clock.now(),
              voidedBy: site.recordedByUserId,
              voidReason: demo.void!,
            })
            .where(eq(expenses.id, id)),
        database,
      );
    }
    if (demo.receipt) {
      const png = demoReceiptPng();
      const key = newStorageKey(orgId);
      await (storage ?? getStorage()).putObject({ key, body: png, contentType: "image/png" });
      await withTenant(
        { orgId },
        async (tx) => {
          const [doc] = await tx
            .insert(documents)
            .values({
              orgId,
              ownerType: "expense",
              ownerId: id,
              kind: "receipt",
              storageKey: key,
              fileName: "receipt.png",
              contentType: "image/png",
              sizeBytes: png.length,
              status: "uploaded",
              uploadedBy: site.recordedByUserId,
              uploadedAt: clock.now(),
            })
            .returning({ id: documents.id });
          await tx.update(expenses).set({ receiptDocumentId: doc!.id }).where(eq(expenses.id, id));
        },
        database,
      );
    }
  }
  return { expensesCreated: created.length };
}
