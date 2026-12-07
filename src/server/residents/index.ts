import "server-only";

/** What pages, actions and components may use from residents (ARCHITECTURE.md). */
export {
  createResident,
  createResidentSchema,
  getResident,
  listResidents,
  listResidentsSchema,
  residentIdSchema,
  updateResident,
  updateResidentSchema,
  type ResidentDetail,
  type ResidentPage,
  type ResidentSummary,
  type TimelineEntry,
} from "./residents";
export { PossibleDuplicateError, type DuplicateCandidate } from "./duplicates";
