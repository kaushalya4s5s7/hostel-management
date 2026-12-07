import "server-only";

/** What pages, actions and components may use from allocation (ARCHITECTURE.md). */
export { assignBed, assignBedSchema, type AssignResult } from "./assign";
export { cancelAllocation, cancelAllocationSchema } from "./cancel";
export { holdBed, holdBedSchema, type HoldResult } from "./holds";
export { listStays, listStaysSchema, type StayStatus, type StayView } from "./history";
export { listVacantBeds, vacantBedsSchema, type VacantBed } from "./vacant";
