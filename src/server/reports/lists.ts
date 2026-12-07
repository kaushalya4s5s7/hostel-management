import "server-only";
import { z } from "zod";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import {
  clockOf,
  filtersSchema,
  offsetOf,
  pageSizeOf,
  requireAll,
  scopedActiveProperties,
  type ReportPage,
  type ReportsDeps,
  type ScopedProperty,
} from "./common";
import { METRIC_PERMISSIONS } from "./command-centre";
import { occupancyCount, occupancyPage, type OccupancyRow } from "./metrics/occupancy";
import { vacancyCount, vacancyPage, type VacancyRow } from "./metrics/vacancy";

/*
 * The drill-downs (Reports section): each lists exactly what its metric counts, one page at a time
 * (`PAGE_SIZE`), in a stable order, from the same query as the tile. The total and the page come
 * from one read-only REPEATABLE READ transaction, so they agree.
 */

const snapshot = { readOnly: true, isolation: "repeatable read" } as const;

export const occupancyFiltersSchema = filtersSchema({});
export const vacancyFiltersSchema = filtersSchema({});

export async function listOccupancy(
  ctx: AuthzCtx,
  rawInput: z.input<typeof occupancyFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<OccupancyRow>> {
  requireAll(ctx, METRIC_PERMISSIONS.occupancy);
  const input = occupancyFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const total = await occupancyCount(tx, counted);
      const rows = await occupancyPage(tx, counted, offsetOf(page, pageSize), pageSize);
      return { rows, total, page, pageSize };
    },
    deps.database ?? db(),
    snapshot,
  );
}

export async function listVacancy(
  ctx: AuthzCtx,
  rawInput: z.input<typeof vacancyFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<VacancyRow>> {
  requireAll(ctx, METRIC_PERMISSIONS.vacancy);
  const input = vacancyFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const total = await vacancyCount(tx, counted, now);
      const rows = await vacancyPage(tx, counted, now, offsetOf(page, pageSize), pageSize);
      return { rows, total, page, pageSize };
    },
    deps.database ?? db(),
    snapshot,
  );
}

/** The active properties in scope, for the property filter of a Reports page (`report.operations`). */
export async function listReportProperties(
  ctx: AuthzCtx,
  deps: ReportsDeps = {},
): Promise<ScopedProperty[]> {
  requireAll(ctx, ["report.operations"]);
  return withTenant(ctx, (tx) => scopedActiveProperties(tx, ctx), deps.database ?? db(), snapshot);
}
