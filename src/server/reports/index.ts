import "server-only";

/** What pages, actions and route handlers may use from reports (ARCHITECTURE.md). */
export {
  commandCentre,
  commandCentreSchema,
  METRIC_PERMISSIONS,
  type CommandCentre,
} from "./command-centre";
export {
  arrivalsFiltersSchema,
  listArrivals,
  listDepartures,
  departuresFiltersSchema,
  listOverdue,
  listTickets,
  overdueFiltersSchema,
  ticketsFiltersSchema,
  listOccupancy,
  listReportProperties,
  listVacancy,
  occupancyFiltersSchema,
  vacancyFiltersSchema,
} from "./lists";
export {
  FINANCE_MAX_DAYS,
  financeLines,
  financeReport,
  financeRows,
  type FinanceLine,
  type FinanceReport,
} from "./finance";
export { holdsAll } from "./common";
export type { ReportPage, ReportsDeps, ScopedProperty } from "./common";
export type { OccupancyMetric, OccupancyRow } from "./metrics/occupancy";
export type { VacancyMetric, VacancyRow } from "./metrics/vacancy";
export type { ArrivalRow, ArrivalsMetric } from "./metrics/arrivals";
export type { DepartureRow, DeparturesMetric } from "./metrics/departures";
export type { OverdueMetric, OverdueRow } from "./metrics/overdue";
export {
  OPEN_TICKET_STATUSES,
  TICKET_PRIORITIES,
  type TicketPriority,
  type TicketRow,
  type TicketsMetric,
} from "./metrics/tickets";
export {
  authorizeExportDownload,
  continueReportExports,
  listOwnExports,
  mayExport,
  CATALOGUE,
  REPORTS,
  requestExport,
  requestExportSchema,
  type ExportListPage,
  type RequestedExport,
  type ExportView,
  type ReportName,
} from "./exports";
