import "server-only";
import { z } from "zod";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { idField, loadBatch, WORKING_STATUSES, type BatchRecord, type ImportDeps } from "./common";

export const importIdSchema = z.strictObject({ batchId: idField });

export interface ContinuedImport {
  batchId: string;
  status: BatchRecord["status"];
  /** The job to kick, while the batch is still working. */
  jobId: string | null;
}

/**
 * `continueImport` (`import.manage`): what the batch page's poll calls. Authorises the batch and
 * says which job to kick after this call; it writes nothing. A batch at rest has nothing to kick.
 * Like every import action it is refused in a read-only organisation (`ORG_READ_ONLY`).
 */
export async function continueImport(
  ctx: AuthzCtx,
  rawInput: z.input<typeof importIdSchema>,
  deps: ImportDeps = {},
): Promise<ContinuedImport> {
  const input = importIdSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const batch = await loadBatch(tx, ctx, input.batchId, { write: true });
      const working = WORKING_STATUSES.includes(batch.status);
      return { batchId: batch.id, status: batch.status, jobId: working ? batch.jobId : null };
    },
    deps.database ?? db(),
  );
}
