import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import {
  commitImport,
  confirmImportUpload,
  requestImportUpload,
  runDryRun,
  setImportMapping,
} from "@/server/imports";
import { withTenant } from "@/server/db/tenant";
import { createLocalStorage, type LocalStorage } from "@/server/files/local";
import type { AuthzCtx } from "@/server/identity/authorize";
import { runJobs } from "@/server/jobs";
import { adminDatabaseUrl } from "./database";
import { database } from "./inventory";

/**
 * Setup shared by the bulk-import tests (feature 12): a local file storage in a temp folder,
 * the browser's part of an upload (request, post the bytes, confirm), a way to work a job to the
 * end, and straight reads of the batch and its rows as stored.
 */

export const IMPORT_LIMITS = {
  IMPORT_MAX_BYTES: 5_242_880,
  IMPORT_MAX_UNCOMPRESSED_BYTES: 52_428_800,
  IMPORT_MAX_ROWS: 25_000,
  IMPORT_CHUNK_ROWS: 1000,
  MAX_BEDS_PER_ROOM: 20,
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  GRACE_DAYS: 7,
  JOB_MAX_ATTEMPTS: 5,
  JOB_BATCH_SECONDS: 40,
  JOB_KICK_SECONDS: 10,
};

const secret = "test-only-secret-0123456789abcdef-import";
let storage: LocalStorage | undefined;

export async function importStorage(): Promise<LocalStorage> {
  storage ??= createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-import-")),
    secret,
  });
  return storage;
}

export async function importDeps(limits: Partial<typeof IMPORT_LIMITS> = {}) {
  return { database, storage: await importStorage(), limits: { ...IMPORT_LIMITS, ...limits } };
}

export type Deps = Awaited<ReturnType<typeof importDeps>>;

export const CSV_TYPE = "text/csv";
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The browser's part: request, send the bytes to storage, confirm. */
export async function upload(
  ctx: AuthzCtx,
  deps: Deps,
  options: {
    kind: "inventory" | "residents" | "opening_balances" | "occupancy";
    propertyId: string;
    bytes: Uint8Array | string;
    fileName?: string;
    contentType?: string;
  },
) {
  const bytes =
    typeof options.bytes === "string" ? new TextEncoder().encode(options.bytes) : options.bytes;
  const fileName = options.fileName ?? "import.csv";
  const contentType = options.contentType ?? CSV_TYPE;
  const ticket = await requestImportUpload(
    ctx,
    {
      kind: options.kind,
      propertyId: options.propertyId,
      fileName,
      contentType,
      sizeBytes: bytes.length,
    },
    deps,
  );
  await deps.storage.acceptUpload(ticket.upload.fields.token!, contentType, bytes);
  const confirmed = await confirmImportUpload(ctx, { batchId: ticket.batchId }, deps);
  return { ...confirmed, requestedBatchId: ticket.batchId };
}

/** Works one job to its end (or the budget) the way a kick or the scheduler would. */
export async function work(
  orgId: string,
  jobId: string | null,
  deps: Deps,
  budgetMs = 60_000,
): Promise<void> {
  if (!jobId) return;
  await runJobs({
    budgetMs,
    only: [jobId],
    orgId,
    database: deps.database,
    limits: deps.limits,
    services: { limits: deps.limits, storage: deps.storage },
  });
}

/** Upload, parse, map (the proposal unless `mapping` is given), dry-run: a batch ready to review. */
export async function validatedBatch(
  ctx: AuthzCtx,
  deps: Deps,
  options: Parameters<typeof upload>[2] & {
    mapping?: Record<string, string>;
    settings?: { cutoverDate?: string; source?: string; note?: string };
  },
) {
  const uploaded = await upload(ctx, deps, options);
  await work(ctx.orgId, uploaded.jobId, deps);
  const batch = await batchRow(ctx.orgId, uploaded.batchId);
  await setImportMapping(
    ctx,
    {
      batchId: uploaded.batchId,
      mapping: options.mapping ?? (batch.mapping as Record<string, string>),
      ...options.settings,
    },
    deps,
  );
  const dry = await runDryRun(ctx, { batchId: uploaded.batchId }, deps);
  await work(ctx.orgId, dry.jobId, deps);
  return uploaded.batchId;
}

/** Commits a validated batch and works the job to the end. */
export async function committedBatch(
  ctx: AuthzCtx,
  deps: Deps,
  batchId: string,
  confirm?: { count: number; totalPaise: number },
) {
  const started = await commitImport(ctx, { batchId, ...(confirm ? { confirm } : {}) }, deps);
  await work(ctx.orgId, started.jobId, deps);
  return batchRow(ctx.orgId, batchId);
}

export interface BatchRow {
  id: string;
  kind: string;
  status: string;
  property_id: string;
  storage_key: string | null;
  file_sha256: string | null;
  headers: string[] | null;
  mapping: Record<string, string> | null;
  row_count: number;
  counts: Record<string, number> | null;
  cursor_row: number;
  last_error: string | null;
  control_count: number | null;
  control_total_paise: string | null;
  cutover_date: string | null;
  source: string | null;
  note: string | null;
  job_id: string | null;
}

/** The batch as stored (read as the administrator, so no role is in the way). */
export async function batchRow(orgId: string, batchId: string): Promise<BatchRow> {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    const { rows } = await admin.query<BatchRow>(
      `select id, kind, status, property_id, storage_key, file_sha256, headers, mapping,
              row_count, counts, cursor_row, last_error, control_count,
              control_total_paise::text, cutover_date::text, source, note, job_id
         from import_batches where id = $1 and org_id = $2`,
      [batchId, orgId],
    );
    return rows[0]!;
  } finally {
    await admin.end();
  }
}

export interface RowRecord {
  row_number: number;
  data: Record<string, string>;
  norm: Record<string, unknown> | null;
  outcome: string;
  errors: {
    field: string | null;
    code: string;
    message: string;
    earlierRow?: number;
    candidates?: { id: string; maskedPhone: string }[];
  }[];
  resolution: string | null;
  target_id: string | null;
}

export async function rowsOf(orgId: string, batchId: string): Promise<RowRecord[]> {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    const { rows } = await admin.query<RowRecord>(
      `select row_number, data, norm, outcome, errors, resolution, target_id
         from import_rows where batch_id = $1 and org_id = $2 order by row_number`,
      [batchId, orgId],
    );
    return rows;
  } finally {
    await admin.end();
  }
}

/** Row counts of every table that has an `org_id`, for the organisation, except `skip`ped ones. */
export async function tenantCounts(
  orgId: string,
  skip: readonly string[] = [],
): Promise<Record<string, number>> {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    const { rows: tables } = await admin.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid
                       and a.attname = 'org_id' and not a.attisdropped)
        order by c.relname`,
    );
    const out: Record<string, number> = {};
    for (const { relname } of tables) {
      if (skip.includes(relname)) continue;
      const { rows } = await admin.query<{ n: string }>(
        `select count(*)::text as n from "${relname}" where org_id = $1`,
        [orgId],
      );
      out[relname] = Number(rows[0]!.n);
    }
    return out;
  } finally {
    await admin.end();
  }
}

/** Audit rows of an action in an organisation, oldest first. */
export async function auditRows(orgId: string, action: string) {
  return withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<{
          entity_id: string;
          actor_user_id: string | null;
          actor_role: string | null;
          after: Record<string, unknown> | null;
          reason: string | null;
        }>(sql`select entity_id, actor_user_id, actor_role, after, reason from audit_log
                where action = ${action} order by created_at, id`)
      ).rows,
    database,
  );
}

/** Residents of an organisation as stored. */
export async function residentsOf(orgId: string) {
  return withTenant(
    { orgId },
    async (tx) =>
      (
        await tx.execute<{
          id: string;
          full_name: string;
          phone_e164: string;
          status: string;
          preferred_property_id: string | null;
          id_doc_type: string;
          id_doc_last4: string | null;
        }>(sql`select id, full_name, phone_e164, status, preferred_property_id, id_doc_type,
                      id_doc_last4 from residents order by created_at, id`)
      ).rows,
    database,
  );
}

/** A CSV text from a header and rows (cells quoted when they need it). */
export function csv(header: string[], rows: string[][]): string {
  const cell = (value: string) =>
    /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export const RESIDENT_HEADER = ["Full name", "Phone", "Email", "ID type", "ID number"];
