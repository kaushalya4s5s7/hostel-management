import "server-only";

/** What pages, actions and components may use from inventory (ARCHITECTURE.md). */
export {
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
