import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, ne } from "drizzle-orm";
import type { ImportKind } from "@/lib/imports/fields";
import type { Database } from "../db/client";
import { auditAsSystem } from "../audit/record";
import { importBatches, memberships, properties } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { FileStorage, ObjectBody } from "../files";
import type { AuthzCtx } from "../identity/authorize";
import { runJobs } from "../jobs";
import { DEMO_PROPERTY_CODE } from "../residents/demo";
import { commitImport } from "./commit";
import type { ImportDeps } from "./common";
import { setImportMapping } from "./mapping";
import { confirmImportUpload, requestImportUpload } from "./upload";
import { runDryRun } from "./validate";

/*
 * Demo imports for the demo organisation (spec bulk-import AC17, ADR-017): on DEMO-1, through the
 * real pipeline (request, upload, confirm, parse, map, dry run, commit), from the bundled sample
 * files in `./demo/`: one residents batch, committed (so the demo has its report), and one
 * inventory batch validated and waiting to be committed. The files live in a throwaway in-memory
 * storage, so seeding needs no bucket. The batches are the demo owner's, their audit rows the system's. Idempotent: a file whose
 * hash already belongs to a batch of the organisation is left alone.
 */

export interface DemoImportsSite {
  orgId: string;
}
export interface DemoImportsResult {
  batchesCreated: number;
}

const SAMPLES: { kind: ImportKind; file: string; commit: boolean }[] = [
  { kind: "residents", file: "residents.csv", commit: true },
  { kind: "inventory", file: "inventory.csv", commit: false },
];

/** A storage that keeps uploads in memory: all the pipeline needs of one batch. */
function memoryStorage(): FileStorage & { accept(key: string, bytes: Uint8Array): void } {
  const objects = new Map<string, Uint8Array>();
  const never = async () => {
    throw new Error("not used by the demo imports");
  };
  return {
    accept: (key, bytes) => void objects.set(key, bytes),
    presignUpload: async ({ key }) => ({ url: "memory", fields: { key } }),
    presignDownload: never,
    readHead: async (key, bytes) => {
      const found = objects.get(key);
      return found
        ? { exists: true, sizeBytes: found.length, head: found.slice(0, bytes) }
        : { exists: false };
    },
    putObject: never,
    writeObject: never,
    deleteObjects: async (keys) => void keys.forEach((key) => objects.delete(key)),
    getObject: async (key, maxBytes): Promise<ObjectBody> => {
      const found = objects.get(key);
      if (!found) return { exists: false };
      return {
        exists: true,
        sizeBytes: found.length,
        body: found.length > maxBytes ? null : found,
      };
    },
  };
}

export function seedDemoImports(
  database: Database,
  site: DemoImportsSite,
  limits?: ImportDeps["limits"],
): Promise<DemoImportsResult> {
  // Every audit row of the seed is the system's, like the other demo seeds.
  return auditAsSystem(() => seedImports(database, site, limits));
}

async function seedImports(
  database: Database,
  site: DemoImportsSite,
  limits?: ImportDeps["limits"],
): Promise<DemoImportsResult> {
  const orgId = site.orgId;
  const found = await withTenant(
    { orgId },
    async (tx) => {
      const [property] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.orgId, orgId), eq(properties.code, DEMO_PROPERTY_CODE)));
      const [owner] = await tx
        .select({ id: memberships.id, userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.orgId, orgId),
            eq(memberships.role, "owner"),
            eq(memberships.status, "active"),
          ),
        );
      return property && owner ? { propertyId: property.id, owner } : null;
    },
    database,
  );
  if (!found) return { batchesCreated: 0 };
  const ctx: AuthzCtx = {
    userId: found.owner.userId,
    orgId,
    role: "owner",
    membershipId: found.owner.id,
    propertyScope: "all",
  };
  const storage = memoryStorage();
  const deps = { database, storage, limits };
  let batchesCreated = 0;

  for (const sample of SAMPLES) {
    const bytes = new Uint8Array(
      await readFile(join(process.cwd(), "src/server/imports/demo", sample.file)),
    );
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = await withTenant(
      { orgId },
      async (tx) =>
        (
          await tx
            .select({ id: importBatches.id })
            .from(importBatches)
            .where(
              and(
                eq(importBatches.orgId, orgId),
                eq(importBatches.kind, sample.kind),
                eq(importBatches.fileSha256, sha256),
                ne(importBatches.status, "cancelled"),
              ),
            )
        ).length > 0,
      database,
    );
    if (known) continue;

    const work = (jobId: string | null) =>
      jobId
        ? runJobs({
            budgetMs: 60_000,
            only: [jobId],
            orgId,
            database,
            limits,
            services: { storage, limits },
          })
        : Promise.resolve(null);
    const ticket = await requestImportUpload(
      ctx,
      {
        kind: sample.kind,
        propertyId: found.propertyId,
        fileName: sample.file,
        contentType: "text/csv",
        sizeBytes: bytes.length,
      },
      deps,
    );
    storage.accept(ticket.upload.fields.key!, bytes);
    const confirmed = await confirmImportUpload(ctx, { batchId: ticket.batchId }, deps);
    await work(confirmed.jobId);
    // The proposal maps the template's own headers.
    const [parsed] = await withTenant(
      { orgId },
      (tx) =>
        tx
          .select({ mapping: importBatches.mapping })
          .from(importBatches)
          .where(eq(importBatches.id, ticket.batchId)),
      database,
    );
    await setImportMapping(
      ctx,
      { batchId: ticket.batchId, mapping: (parsed?.mapping ?? {}) as Record<string, string> },
      deps,
    );
    await work((await runDryRun(ctx, { batchId: ticket.batchId }, deps)).jobId);
    if (sample.commit) {
      await work((await commitImport(ctx, { batchId: ticket.batchId }, deps)).jobId);
    }
    batchesCreated += 1;
  }
  return { batchesCreated };
}
