import { EXPENSE_CATEGORY_VALUES, EXPENSE_MODE_VALUES } from "../db/schema";

/** The fixed lists of an expense (A134): the database checks them, the UI shows these labels. */
export { EXPENSE_CATEGORY_VALUES, EXPENSE_MODE_VALUES };
export type ExpenseCategory = (typeof EXPENSE_CATEGORY_VALUES)[number];
export type ExpenseMode = (typeof EXPENSE_MODE_VALUES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  utilities: "Utilities",
  repairs: "Repairs",
  salaries: "Salaries",
  food: "Food",
  supplies: "Supplies",
  rent_and_lease: "Rent and lease",
  internet_and_phone: "Internet and phone",
  other: "Other",
};

export const EXPENSE_MODE_LABELS: Record<ExpenseMode, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  upi: "UPI",
  card: "Card",
  other: "Other",
};

/** Most paise one expense may hold (spec "Record"). */
export const EXPENSE_MAX_PAISE = 1_000_000_000_000;
export const EXPENSE_MIN_DATE = "2000-01-01";
export const VENDOR_MAX = 120;
export const DESCRIPTION_MAX = 500;
export const REASON_MAX = 500;
