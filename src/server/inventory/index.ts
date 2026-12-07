import "server-only";
import { env } from "../env";

/** What pages, actions and components may use from inventory (ARCHITECTURE.md). */
export {
  archiveProperty,
  archivePropertySchema,
  createProperty,
  createPropertySchema,
  getProperty,
  listProperties,
  propertyIdSchema,
  PROPERTY_MODE_LABELS,
  PROPERTY_MODES,
  updateProperty,
  updatePropertySchema,
  type PropertyDetail,
  type PropertyList,
  type PropertyMode,
  type PropertySummary,
} from "./properties";
export {
  listStructure,
  upsertBlock,
  upsertBlockSchema,
  upsertFloor,
  upsertFloorSchema,
  type Structure,
} from "./structure";
export {
  addBeds,
  addBedsSchema,
  archiveBed,
  archiveBedSchema,
  createRoom,
  createRoomSchema,
  currentRate,
  listRooms,
  listRoomTypes,
  setRateCard,
  setRateCardSchema,
  upsertRoomType,
  upsertRoomTypeSchema,
  type RateCardView,
  type RoomTypeView,
  type RoomView,
} from "./rooms";

/** The most beds a room may have (`MAX_BEDS_PER_ROOM`), for forms that say so. */
export function maxBedsPerRoomSetting(): number {
  return env().MAX_BEDS_PER_ROOM;
}
export { bedAllocatable, setBedCondition, setBedConditionSchema } from "./conditions";
export {
  boardFor,
  boardQuerySchema,
  type Board,
  type BoardBed,
  type BoardBlock,
  type BoardFloor,
  type BoardRoom,
  type BoardSummary,
} from "./board";
