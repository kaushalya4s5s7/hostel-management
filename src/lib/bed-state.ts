/** What the bed board shows, derived and never stored (GLOSSARY: Bed state). */
export const BED_STATES = [
  "vacant",
  "reserved",
  "occupied",
  "cleaning",
  "maintenance",
  "blocked",
] as const;
export type BedState = (typeof BED_STATES)[number];

/** The physical condition a bed is set to (`beds.condition`). */
export const BED_CONDITIONS = ["ready", "cleaning", "maintenance", "blocked"] as const;
export type BedCondition = (typeof BED_CONDITIONS)[number];

export const BED_CONDITION_LABELS: Record<BedCondition, string> = {
  ready: "Ready",
  cleaning: "Cleaning",
  maintenance: "Under maintenance",
  blocked: "Blocked",
};

/** The stay facts the shown state needs (read through `staysByBed`; feature 4 fills it in). */
export type StayKind = "occupied" | "reserved" | null | undefined;

/**
 * The state shown for a bed (doc 04 §4.2.2): `blocked` / `maintenance` / `cleaning` come from
 * the condition, `occupied` / `reserved` from stays, otherwise `vacant`. One pure function, so
 * the board, the filters and the counts can't disagree. Precedence when both apply: a blocked
 * bed is blocked; a resident in the bed makes it occupied; then maintenance, cleaning, a
 * reservation, and last vacant.
 */
export function bedState(condition: BedCondition, stay: StayKind): BedState {
  if (condition === "blocked") return "blocked";
  if (stay === "occupied") return "occupied";
  if (condition === "maintenance") return "maintenance";
  if (condition === "cleaning") return "cleaning";
  if (stay === "reserved") return "reserved";
  return "vacant";
}
