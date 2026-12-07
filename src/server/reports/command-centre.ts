import "server-only";
import { z } from "zod";
import { db } from "../db/client";
import { withTenant } from "../db/tenant";
import type { AuthzCtx } from "../identity/authorize";
import {
  clockOf,
  holdsAll,
  propertyIdField,
  scopedActiveProperties,
  windowDaysOf,
  type ReportsDeps,
  type ScopedProperty,
} from "./common";
import { occupancyMetric, type OccupancyMetric } from "./metrics/occupancy";
import { vacancyMetric, type VacancyMetric } from "./metrics/vacancy";
import { arrivalsMetric, type ArrivalsMetric } from "./metrics/arrivals";
import { overdueAll, overdueMetric, type OverdueMetric } from "./metrics/overdue";
import { ticketsMetric, type TicketsMetric } from "./metrics/tickets";
import { departuresMetric, type DeparturesMetric } from "./metrics/departures";

/*
 * The command centre (F16.2): the metrics part of the Overview page. Every metric of one view is
 * read in one read-only transaction at REPEATABLE READ, so they agree with each other; a metric
 * is present only if the caller holds its permissions (spec "Command centre").
 */

export const commandCentreSchema = z.strictObject({ propertyId: propertyIdField });

/** The permissions each metric needs, on top of `report.operations` (spec table, A133). */
export const METRIC_PERMISSIONS = {
  occupancy: ["report.operations", "property.view"],
  vacancy: ["report.operations", "property.view"],
  arrivals: ["report.operations", "resident.view"],
  overdue: ["report.operations", "ledger.view"],
  tickets: ["report.operations", "ticket.view"],
  departures: ["report.operations", "resident.view"],
} as const;

export interface CommandCentre {
  /** The instant every number was computed at. */
  asOf: string;
  /** The active properties in scope (for the filter), and the one filtered to if any. */
  properties: ScopedProperty[];
  propertyId: string | null;
  metrics: {
    occupancy?: OccupancyMetric;
    vacancy?: VacancyMetric;
    arrivals?: ArrivalsMetric;
    overdue?: OverdueMetric;
    tickets?: TicketsMetric;
    departures?: DeparturesMetric;
  };
}

/**
 * `commandCentre` (`report.operations` for any metric): the metrics the caller may see for the
 * active properties in scope, optionally one property. A role without `report.operations` gets
 * no metrics (not an error: its Overview is unchanged). A property outside the scope or of
 * another organisation → `NOT_FOUND`; an archived one → zeros.
 */
export async function commandCentre(
  ctx: AuthzCtx,
  rawInput: z.input<typeof commandCentreSchema> = {},
  deps: ReportsDeps = {},
): Promise<CommandCentre> {
  const input = commandCentreSchema.parse(rawInput);
  const now = clockOf(deps).now();
  const empty: CommandCentre = {
    asOf: now.toISOString(),
    properties: [],
    propertyId: input.propertyId ?? null,
    metrics: {},
  };
  if (!holdsAll(ctx, ["report.operations"])) return empty;
  const wants = {
    occupancy: holdsAll(ctx, METRIC_PERMISSIONS.occupancy),
    vacancy: holdsAll(ctx, METRIC_PERMISSIONS.vacancy),
    arrivals: holdsAll(ctx, METRIC_PERMISSIONS.arrivals),
    overdue: holdsAll(ctx, METRIC_PERMISSIONS.overdue),
    tickets: holdsAll(ctx, METRIC_PERMISSIONS.tickets),
    departures: holdsAll(ctx, METRIC_PERMISSIONS.departures),
  };
  const windowDays = windowDaysOf(deps);
  return withTenant(
    ctx,
    async (tx) => {
      const counted = await scopedActiveProperties(tx, ctx, input.propertyId);
      const metrics: CommandCentre["metrics"] = {};
      if (wants.occupancy) {
        metrics.occupancy = await occupancyMetric(tx, counted);
        await deps.afterMetric?.("occupancy");
      }
      if (wants.vacancy) {
        metrics.vacancy = await vacancyMetric(tx, counted, now);
        await deps.afterMetric?.("vacancy");
      }
      if (wants.arrivals) {
        metrics.arrivals = await arrivalsMetric(tx, counted, now, windowDays);
        await deps.afterMetric?.("arrivals");
      }
      if (wants.overdue) {
        metrics.overdue = overdueMetric(await overdueAll(tx, counted, now));
        await deps.afterMetric?.("overdue");
      }
      if (wants.tickets) {
        metrics.tickets = await ticketsMetric(tx, counted);
        await deps.afterMetric?.("tickets");
      }
      if (wants.departures) {
        metrics.departures = await departuresMetric(tx, counted, now, windowDays);
        await deps.afterMetric?.("departures");
      }
      const all = input.propertyId === undefined ? counted : await scopedActiveProperties(tx, ctx);
      return { ...empty, properties: all, metrics };
    },
    deps.database ?? db(),
    { readOnly: true, isolation: "repeatable read" },
  );
}
