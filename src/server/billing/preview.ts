import "server-only";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import { loadProperty } from "../inventory/common";
import { chunkSizeOf, clockOf, pageSizeOf, type BillingDeps } from "./common";
import { loadChunk, loadPropertyContext, nextResidentIds, planChunk } from "./engine";
import { checkRunPeriod, startCycleRunSchema } from "./runs";

export interface PreviewRow {
  residentId: string;
  name: string;
  /** The cycle invoice's total. */
  cyclePaise: number;
  /** Deposit invoices issued next to it. */
  depositPaise: number;
}

export interface RunPreview {
  periodStart: string;
  /** Residents who would get a cycle invoice. */
  residentsToInvoice: number;
  depositInvoices: number;
  /** Credits for days billed after a stay ended: how many, and their (negative) total. */
  credits: number;
  creditPaise: number;
  /** Cycle and deposit invoices and credits together: what the run's total will be. */
  totalPaise: number;
  /** The first `PAGE_SIZE` residents with their amounts. */
  residents: PreviewRow[];
  more: boolean;
}

/**
 * `previewCycleRun` (`billing.run`, AC10): what a run would issue, computed by the engine's own
 * pure planning in a read-only transaction and discarded, so the confirm step and the run can't
 * drift. Validates like `startCycleRun`. It writes nothing: no rows, no audit, no job.
 */
export async function previewCycleRun(
  ctx: AuthzCtx,
  rawInput: z.input<typeof startCycleRunSchema>,
  deps: BillingDeps = {},
): Promise<RunPreview> {
  const input = startCycleRunSchema.parse(rawInput);
  const clock = clockOf(deps);
  const limit = chunkSizeOf(deps.limits);
  const pageSize = pageSizeOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      // Nothing below may write: the database refuses it.
      await tx.execute(sql`set transaction read only`);
      // A read-only transaction takes no row locks: the property is read unlocked.
      await loadProperty(tx, ctx, "billing.run", input.propertyId);
      const property = await loadPropertyContext(tx, ctx.orgId, input.propertyId);
      checkRunPeriod(property, input.periodStart, clock.now());

      const preview: RunPreview = {
        periodStart: input.periodStart,
        residentsToInvoice: 0,
        depositInvoices: 0,
        credits: 0,
        creditPaise: 0,
        totalPaise: 0,
        residents: [],
        more: false,
      };
      let cursor: string | null = null;
      for (;;) {
        const ids = await nextResidentIds(tx, ctx.orgId, property.id, cursor, limit);
        if (ids.length === 0) break;
        const data = await loadChunk(tx, property, input.periodStart, ids);
        for (const plan of planChunk(data, property, input.periodStart, ids)) {
          for (const credit of plan.credits) {
            preview.credits += 1;
            preview.creditPaise += credit.totalPaise;
            preview.totalPaise += credit.totalPaise;
          }
          if (plan.skipped || plan.lines.length === 0) continue;
          const deposit = plan.deposits.reduce((sum, d) => sum + d.amountPaise, 0);
          preview.residentsToInvoice += 1;
          preview.depositInvoices += plan.deposits.length;
          preview.totalPaise += plan.totalPaise + deposit;
          if (preview.residents.length < pageSize) {
            preview.residents.push({
              residentId: plan.residentId,
              name: plan.name,
              cyclePaise: plan.totalPaise,
              depositPaise: deposit,
            });
          } else {
            preview.more = true;
          }
        }
        cursor = ids[ids.length - 1]!;
        if (ids.length < limit) break;
      }
      return preview;
    },
    deps.database ?? db(),
  );
}
