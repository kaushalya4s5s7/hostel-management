import "server-only";

/** What pages, actions and route handlers may use from reports (ARCHITECTURE.md). */
export {
  commandCentre,
  commandCentreSchema,
  METRIC_PERMISSIONS,
  type CommandCentre,
} from "./command-centre";
export {
  listOccupancy,
  listReportProperties,
  listVacancy,
  occupancyFiltersSchema,
  vacancyFiltersSchema,
} from "./lists";
export { holdsAll } from "./common";
export type { ReportPage, ReportsDeps, ScopedProperty } from "./common";
export type { OccupancyMetric, OccupancyRow } from "./metrics/occupancy";
export type { VacancyMetric, VacancyRow } from "./metrics/vacancy";
