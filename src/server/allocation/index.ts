import "server-only";

/** What pages, actions and components may use from allocation (ARCHITECTURE.md). */
export { assignBed, assignBedSchema, type AssignResult } from "./assign";
export { checkIn, checkInSchema, type CheckInResult } from "./check-in";
export { cancelAllocation, cancelAllocationSchema } from "./cancel";
export { holdBed, holdBedSchema, type HoldResult } from "./holds";
export {
  listStays,
  listStaysSchema,
  ownStay,
  ownStaySchema,
  residentRulesAcceptedAt,
  type OwnStay,
  type StayStatus,
  type StayView,
} from "./history";
export { listVacantBeds, vacantBedsSchema, type VacantBed } from "./vacant";
export { transferResident, transferResidentSchema, type TransferResult } from "./transfer";
// resident-portal
export {
  ownRoom,
  ownRoomSchema,
  ownStayHistory,
  type OwnRoom,
  type OwnStayHistoryEntry,
} from "./portal";
// bulk-import (current occupancy)
export { placeImportedStay, type ImportedStayInput } from "./import";
