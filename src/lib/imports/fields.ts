import { lastFour } from "@/lib/residents";

/*
 * The words of the bulk import (spec bulk-import), pure so the pages, the templates, the mapping
 * proposal and the row rules all read one table per kind. Nothing here sees a full ID number:
 * `maskIdNumber` runs at parse, before a cell is staged (N6).
 */

export const IMPORT_KINDS = ["inventory", "residents", "opening_balances", "occupancy"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const IMPORT_KIND_LABELS: Record<ImportKind, string> = {
  inventory: "Rooms and beds",
  residents: "Residents",
  opening_balances: "Opening balances",
  occupancy: "Current occupancy",
};

/** Kinds that can be imported now. */
export const AVAILABLE_KINDS: readonly ImportKind[] = [
  "inventory",
  "residents",
  "opening_balances",
  "occupancy",
];

export interface FieldSpec {
  /** The key the row rules read (`fullName`). */
  key: string;
  /** The template's column header, and what the mapping screen shows. */
  header: string;
  required: boolean;
  /** One line for the template's Notes sheet. */
  format: string;
  example: string;
}

export const RESIDENT_FIELDS: readonly FieldSpec[] = [
  {
    key: "fullName",
    header: "Full name",
    required: true,
    format: "Text, up to 100 characters",
    example: "Asha Verma",
  },
  {
    key: "phone",
    header: "Phone",
    required: true,
    format: "Mobile number, e.g. 98765 43210 or +44 7700 900123",
    example: "98765 43210",
  },
  {
    key: "email",
    header: "Email",
    required: false,
    format: "name@example.com",
    example: "asha@example.com",
  },
  {
    key: "emergencyName",
    header: "Emergency contact name",
    required: false,
    format: "Text, up to 100 characters",
    example: "Ravi Verma",
  },
  {
    key: "emergencyPhone",
    header: "Emergency contact phone",
    required: false,
    format: "Mobile number",
    example: "98765 43211",
  },
  {
    key: "emergencyRelation",
    header: "Emergency contact relation",
    required: false,
    format: "Text, up to 50 characters",
    example: "Father",
  },
  {
    key: "idType",
    header: "ID type",
    required: false,
    format: "none, passport, driving licence, voter ID, PAN or other. Aadhaar is not accepted.",
    example: "passport",
  },
  {
    key: "idNumber",
    header: "ID number",
    required: false,
    format: "Only its last 4 characters are kept. Aadhaar numbers are refused.",
    example: "P1234567",
  },
  {
    key: "notes",
    header: "Notes",
    required: false,
    format: "Text, up to 1,000 characters",
    example: "Arrives in January",
  },
];

export const INVENTORY_FIELDS: readonly FieldSpec[] = [
  {
    key: "roomType",
    header: "Room type",
    required: true,
    format: "Text, up to 60 characters. A new type is created with this capacity and rate.",
    example: "Double sharing",
  },
  {
    key: "capacity",
    header: "Capacity",
    required: true,
    format:
      "Whole number of beds the room type holds, at least 1 and within the organisation's limit",
    example: "2",
  },
  {
    key: "monthlyRate",
    header: "Monthly rate",
    required: true,
    format:
      "Rupees, up to 2 decimals. Used only for a new room type; an existing type keeps its rates.",
    example: "8500",
  },
  {
    key: "roomNumber",
    header: "Room number",
    required: true,
    format: "Text, up to 20 characters. Rows with the same number make one room.",
    example: "101",
  },
  {
    key: "bedCode",
    header: "Bed code",
    required: true,
    format: "Text, up to 30 characters, unique in the property",
    example: "101-A",
  },
  {
    key: "block",
    header: "Block",
    required: false,
    format: "Text, up to 60 characters. Created if the property has no such block.",
    example: "North",
  },
  {
    key: "floor",
    header: "Floor",
    required: false,
    format: "Text, up to 60 characters (Ground, 1, 2 ...). Created if missing.",
    example: "Ground",
  },
  {
    key: "accessible",
    header: "Accessible",
    required: false,
    format: "yes or no",
    example: "no",
  },
];

export const OPENING_BALANCE_FIELDS: readonly FieldSpec[] = [
  {
    key: "residentPhone",
    header: "Resident phone",
    required: true,
    format:
      "The phone number the resident is registered with. Leave it empty to find them by email.",
    example: "98765 43210",
  },
  {
    key: "residentEmail",
    header: "Resident email",
    required: false,
    format: "Used only when the phone is empty",
    example: "asha@example.com",
  },
  {
    key: "amountDue",
    header: "Amount due",
    required: true,
    format: "Rupees, up to 2 decimals. A negative amount is an advance credit.",
    example: "4500.50",
  },
  {
    key: "dueDate",
    header: "Due date",
    required: false,
    format: "YYYY-MM-DD or DD/MM/YYYY. Empty means the cutover date.",
    example: "2027-01-10",
  },
  {
    key: "note",
    header: "Note",
    required: false,
    format: "Text, up to 200 characters. Shown on the invoice.",
    example: "Rent for December",
  },
];

export const OCCUPANCY_FIELDS: readonly FieldSpec[] = [
  {
    key: "residentPhone",
    header: "Resident phone",
    required: true,
    format: "The phone number the resident is registered with",
    example: "98765 43210",
  },
  {
    key: "bedCode",
    header: "Bed code",
    required: true,
    format: "The bed's code in this property; it must be ready and vacant",
    example: "101-A",
  },
  {
    key: "movedInDate",
    header: "Moved in",
    required: true,
    format: "YYYY-MM-DD or DD/MM/YYYY, not after the cutover date",
    example: "2026-06-10",
  },
  {
    key: "monthlyRate",
    header: "Monthly rate",
    required: true,
    format: "Rupees, up to 2 decimals",
    example: "8500",
  },
  {
    key: "billingCycle",
    header: "Billing cycle",
    required: false,
    format: "monthly, quarterly, semester or annual. Empty means monthly.",
    example: "monthly",
  },
  {
    key: "depositAgreed",
    header: "Deposit agreed",
    required: false,
    format: "Rupees. Empty means none.",
    example: "10000",
  },
  {
    key: "depositPaid",
    header: "Deposit already paid",
    required: false,
    format: "Rupees, not above the deposit agreed. Empty means none.",
    example: "10000",
  },
];

/** The field table of a kind; later tickets add the other kinds. */
export const FIELD_TABLES: Partial<Record<ImportKind, readonly FieldSpec[]>> = {
  residents: RESIDENT_FIELDS,
  inventory: INVENTORY_FIELDS,
  opening_balances: OPENING_BALANCE_FIELDS,
  occupancy: OCCUPANCY_FIELDS,
};

export function fieldsOf(kind: ImportKind): readonly FieldSpec[] {
  return FIELD_TABLES[kind] ?? [];
}

/** A header or field name compared ignoring case, spaces and punctuation. */
export function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The mapping the parse proposes: a header equal to a template field (ignoring case, spaces and
 * punctuation) is mapped to it; a field is proposed for the first header that matches it only.
 */
export function proposeMapping(
  kind: ImportKind,
  headers: readonly string[],
): Record<string, string> {
  const byName = new Map<string, string>();
  for (const field of fieldsOf(kind)) {
    byName.set(normalizeHeader(field.header), field.key);
    byName.set(normalizeHeader(field.key), field.key);
  }
  const taken = new Set<string>();
  const mapping: Record<string, string> = {};
  for (const header of headers) {
    const key = byName.get(normalizeHeader(header));
    if (key && !taken.has(key)) {
      mapping[header] = key;
      taken.add(key);
    }
  }
  return mapping;
}

/** Headers that hold a government ID number: the column is masked at parse. */
const ID_NUMBER_HEADERS = new Set([
  "idnumber",
  "idno",
  "idnum",
  "govtid",
  "governmentid",
  "idproofnumber",
  "aadhaar",
  "aadhaarnumber",
  "aadhaarno",
  "aadhar",
  "aadharnumber",
  "aadharno",
  "uid",
]);

export function isIdNumberHeader(header: string): boolean {
  return ID_NUMBER_HEADERS.has(normalizeHeader(header));
}

const AADHAAR_MARK = "AADHAAR:";

/**
 * An ID number as it may be staged: its last 4 characters, nothing more (N6). A number that
 * looks like an Aadhaar (12 digits) keeps a marker so the row can be refused without keeping
 * the number. Idempotent.
 */
export function maskIdNumber(raw: string): string {
  const text = raw.trim();
  if (text === "" || text.startsWith(AADHAAR_MARK)) return text;
  const last4 = lastFour(text);
  return /^\d{12}$/.test(text.replace(/[\s-]/g, "")) ? `${AADHAAR_MARK}${last4}` : last4;
}

/** Whether a masked ID cell came from something that looked like an Aadhaar number. */
export function looksLikeAadhaar(masked: string): boolean {
  return masked.startsWith(AADHAAR_MARK);
}

/** The ID number cell as the residents rules take it: the last 4 characters only. */
export function idLast4Of(masked: string): string {
  return masked.startsWith(AADHAAR_MARK) ? masked.slice(AADHAAR_MARK.length) : masked;
}

/** The first cell of a template's example row starts with this, so it can't be mistaken for data. */
export const EXAMPLE_PREFIX = "Example: ";

/** The example row of a kind's template, in column order. */
export function exampleRow(kind: ImportKind): string[] {
  return fieldsOf(kind).map((field, index) =>
    index === 0 ? `${EXAMPLE_PREFIX}${field.example}` : field.example,
  );
}

/**
 * Whether a file's row is the template's example row, returned unchanged: every template column
 * holds its example value. Such a row is skipped at parse.
 */
export function isExampleRow(
  kind: ImportKind,
  headers: readonly string[],
  cells: readonly string[],
): boolean {
  const fields = fieldsOf(kind);
  if (fields.length === 0) return false;
  const example = exampleRow(kind);
  return fields.every((field, index) => {
    const column = headers.findIndex(
      (header) => normalizeHeader(header) === normalizeHeader(field.header),
    );
    return column >= 0 && (cells[column] ?? "").trim() === example[index];
  });
}
