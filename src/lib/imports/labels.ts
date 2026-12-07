/*
 * Words the import pages use for statuses, outcomes and failures (spec bulk-import "Screens").
 * Pure, so the pages and the report share them.
 */

export const IMPORT_STATUS_LABELS = {
  pending_upload: "Waiting for the file",
  uploaded: "Reading the file",
  parsing: "Reading the file",
  parsed: "Map the columns",
  mapped: "Ready for the dry run",
  validating: "Checking every row",
  validated: "Ready to review",
  committing: "Importing",
  committed: "Imported",
  failed: "Stopped",
  cancelled: "Cancelled",
} as const;
export type ImportStatusKey = keyof typeof IMPORT_STATUS_LABELS;

export const IMPORT_OUTCOME_LABELS = {
  pending: "Not checked",
  valid: "Ready",
  invalid: "Has errors",
  duplicate: "Possible duplicate",
  exists: "Already there",
} as const;

/** The steps of the stepper, in order. */
export const IMPORT_STEPS = ["Upload", "Map", "Dry run", "Review", "Commit", "Report"] as const;

/** Which step a status belongs to (an index into `IMPORT_STEPS`). */
export function stepOf(status: string): number {
  switch (status) {
    case "pending_upload":
    case "uploaded":
    case "parsing":
      return 0;
    case "parsed":
    case "mapped":
      return 1;
    case "validating":
      return 2;
    case "validated":
      return 3;
    case "committing":
    case "failed":
      return 4;
    case "committed":
      return 5;
    default:
      return 0;
  }
}

/** A stored failure code as a sentence. */
export function importFailureLabel(code: string | null): string {
  switch (code) {
    case "TOO_MANY_ROWS":
      return "The file has more rows than one import allows. Split it and import the parts.";
    case "TOO_MANY_COLUMNS":
      return "The file has too many columns.";
    case "NO_HEADER":
      return "The first row of the file must name the columns.";
    case "UPLOAD_MISSING":
      return "The file could not be found. Upload it again.";
    case "ORG_READ_ONLY":
      return "Your plan has lapsed, so the import stopped. Renew it, then continue: nothing is imported twice.";
    case "INVALID_TRANSITION":
      return "The property was archived, so the import stopped.";
    case null:
      return "The import stopped. You can continue it: nothing is imported twice.";
    default:
      return "The import stopped. You can continue it: nothing is imported twice.";
  }
}
