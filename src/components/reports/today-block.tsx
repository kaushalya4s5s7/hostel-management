import { Label } from "@/components/ui/label";
import { buttonVariants } from "@/components/ui/button";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { hrefWith } from "@/lib/reports/params";
import type { CommandCentre } from "@/server/reports";
import { MetricTile } from "./metric-tile";
import { SELECT_CLASS } from "./property-select";

const asOfFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: DEFAULT_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/**
 * The command centre block of the Overview (F16.2): the property filter, the tiles the role may
 * see (each a link to its list with the same filter) and the as-of time. Nothing is cached.
 */
export function TodayBlock({ orgSlug, centre }: { orgSlug: string; centre: CommandCentre }) {
  const { metrics, properties } = centre;
  const filter = centre.propertyId ?? undefined;
  const link = (list: string) => hrefWith(`/o/${orgSlug}/reports/${list}`, { property: filter });
  const occupancy = metrics.occupancy;
  const vacancy = metrics.vacancy;
  const { arrivals, departures, overdue, tickets } = metrics;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <section aria-labelledby="today-heading" className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="today-heading" className="font-heading text-xl font-semibold">
            Today
          </h2>
          <p className="text-[13px] text-muted-foreground">
            As of {asOfFormat.format(new Date(centre.asOf)).toLowerCase()}
          </p>
        </div>
        <form method="get" className="flex items-end gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="today-property">Property</Label>
            <select
              id="today-property"
              name="property"
              defaultValue={filter ?? ""}
              className={SELECT_CLASS}
            >
              <option value="">All properties</option>
              {properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name} ({property.code})
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply
          </button>
        </form>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {occupancy ? (
          <MetricTile
            href={link("occupancy")}
            label="Occupancy"
            value={`${occupancy.ratePercent.toFixed(1)} %`}
            hint={`${occupancy.occupied} of ${occupancy.physical} beds occupied`}
            summary={`${occupancy.occupied} of ${occupancy.physical} beds occupied, ${occupancy.ratePercent.toFixed(1)} %`}
          />
        ) : null}
        {vacancy ? (
          <MetricTile
            href={link("vacancy")}
            label="Sellable vacancy"
            value={vacancy.vacant}
            hint={`of ${vacancy.sellable} sellable beds`}
            summary={`${vacancy.vacant} of ${vacancy.sellable} sellable beds vacant`}
          />
        ) : null}
        {arrivals ? (
          <MetricTile
            href={link("arrivals")}
            label="Arrivals"
            value={arrivals.count}
            hint={`${arrivals.late} late · next ${arrivals.windowDays} days`}
            summary={`${plural(arrivals.count, "arrival", "arrivals")} expected in the next ${plural(arrivals.windowDays, "day", "days")}, ${arrivals.late} late`}
          />
        ) : null}
        {departures ? (
          <MetricTile
            href={link("departures")}
            label="Departures"
            value={departures.count}
            hint={`${departures.late} late · next ${departures.windowDays} days`}
            summary={`${plural(departures.count, "departure", "departures")} expected in the next ${plural(departures.windowDays, "day", "days")}, ${departures.late} late`}
          />
        ) : null}
        {overdue ? (
          <MetricTile
            href={link("overdue")}
            label="Overdue dues"
            value={formatPaise(overdue.totalPaise)}
            hint={`${plural(overdue.invoices, "invoice", "invoices")} · ${plural(overdue.residents, "resident", "residents")}`}
            summary={`${formatPaise(overdue.totalPaise)} overdue across ${plural(overdue.invoices, "invoice", "invoices")} and ${plural(overdue.residents, "resident", "residents")}`}
          />
        ) : null}
        {tickets ? (
          <MetricTile
            href={link("tickets")}
            label="Open tickets"
            value={tickets.count}
            hint={`${tickets.emergency} emergency`}
            summary={`${plural(tickets.count, "open ticket", "open tickets")}, ${tickets.emergency} emergency`}
          />
        ) : null}
      </div>
    </section>
  );
}
