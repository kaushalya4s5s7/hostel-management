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
  windowDaysOf,
  type ReportPage,
  type ReportsDeps,
  type ScopedProperty,
} from "./common";
import { METRIC_PERMISSIONS } from "./command-centre";
import { arrivalsCount, arrivalsPage, type ArrivalRow } from "./metrics/arrivals";
import { departuresCount, departuresPage, type DepartureRow } from "./metrics/departures";
import { overdueAll, type OverdueRow } from "./metrics/overdue";
import { TICKET_PRIORITIES, ticketsCount, ticketsPage, type TicketRow } from "./metrics/tickets";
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
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const total = await occupancyCount(tx, counted);
      const rows = await occupancyPage(tx, counted, offsetOf(page, pageSize), pageSize);
      return { rows, total, page, pageSize, asOf: now.toISOString() };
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
      return { rows, total, page, pageSize, asOf: now.toISOString() };
    },
    deps.database ?? db(),
    snapshot,
  );
}

export const arrivalsFiltersSchema = filtersSchema({
  window: z.number().int().min(1, "Use 1 to 31 days.").max(31, "Use 1 to 31 days.").optional(),
});
export const overdueFiltersSchema = filtersSchema({
  minDays: z.number().int().min(0, "Use 0 to 365 days.").max(365, "Use 0 to 365 days.").optional(),
});
export const ticketsFiltersSchema = filtersSchema({
  priority: z.enum(TICKET_PRIORITIES, { error: "Pick a priority from the list." }).optional(),
});

export async function listArrivals(
  ctx: AuthzCtx,
  rawInput: z.input<typeof arrivalsFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<ArrivalRow> & { windowDays: number }> {
  requireAll(ctx, METRIC_PERMISSIONS.arrivals);
  const input = arrivalsFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const now = clockOf(deps).now();
  const windowDays = windowDaysOf(deps, input.window);
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const total = await arrivalsCount(tx, counted, now, windowDays);
      const rows = await arrivalsPage(
        tx,
        counted,
        now,
        windowDays,
        offsetOf(page, pageSize),
        pageSize,
      );
      return { rows, total, page, pageSize, windowDays, asOf: now.toISOString() };
    },
    deps.database ?? db(),
    snapshot,
  );
}

export async function listOverdue(
  ctx: AuthzCtx,
  rawInput: z.input<typeof overdueFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<OverdueRow>> {
  requireAll(ctx, METRIC_PERMISSIONS.overdue);
  const input = overdueFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const all = await overdueAll(tx, counted, now, input.minDays ?? 0);
      const at = offsetOf(page, pageSize);
      return {
        rows: all.slice(at, at + pageSize),
        total: all.length,
        page,
        pageSize,
        asOf: now.toISOString(),
      };
    },
    deps.database ?? db(),
    snapshot,
  );
}

export async function listTickets(
  ctx: AuthzCtx,
  rawInput: z.input<typeof ticketsFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<TicketRow>> {
  requireAll(ctx, METRIC_PERMISSIONS.tickets);
  const input = ticketsFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const now = clockOf(deps).now();
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const filters = { priority: input.priority };
      const total = await ticketsCount(tx, counted, filters);
      const rows = await ticketsPage(tx, counted, now, filters, offsetOf(page, pageSize), pageSize);
      return { rows, total, page, pageSize, asOf: now.toISOString() };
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

export const departuresFiltersSchema = arrivalsFiltersSchema;

/** Departures (part 2): checked-in stays with an active notice exiting inside the window, late ones included. */
export async function listDepartures(
  ctx: AuthzCtx,
  rawInput: z.input<typeof departuresFiltersSchema> = {},
  deps: ReportsDeps = {},
): Promise<ReportPage<DepartureRow> & { windowDays: number }> {
  requireAll(ctx, METRIC_PERMISSIONS.departures);
  const input = departuresFiltersSchema.parse(rawInput);
  const pageSize = pageSizeOf(deps);
  const page = input.page ?? 1;
  const now = clockOf(deps).now();
  const windowDays = windowDaysOf(deps, input.window);
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const total = await departuresCount(tx, counted, now, windowDays);
      const rows = await departuresPage(
        tx,
        counted,
        now,
        windowDays,
        offsetOf(page, pageSize),
        pageSize,
      );
      return { rows, total, page, pageSize, windowDays, asOf: now.toISOString() };
    },
    deps.database ?? db(),
    snapshot,
  );
}
