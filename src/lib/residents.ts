/*
 * Resident words and normalisers (spec residents). Pure: used by the services, the forms and
 * the tests. Nothing here ever sees a full ID number.
 */

export const ID_DOC_TYPES = [
  "none",
  "passport",
  "driving_licence",
  "voter_id",
  "pan",
  "other",
] as const;
export type IdDocType = (typeof ID_DOC_TYPES)[number];
export const ID_DOC_TYPE_LABELS: Record<IdDocType, string> = {
  none: "No ID given",
  passport: "Passport",
  driving_licence: "Driving licence",
  voter_id: "Voter ID",
  pan: "PAN",
  other: "Other ID",
};

export const ONBOARDING_STATUSES = ["not_invited", "invited", "in_progress", "submitted"] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];
export const ONBOARDING_LABELS: Record<OnboardingStatus, string> = {
  not_invited: "Not invited",
  invited: "Invited",
  in_progress: "In progress",
  submitted: "Submitted",
};

export const VERIFICATION_STATUSES = ["pending", "verified", "rejected"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  pending: "Pending",
  verified: "Verified",
  rejected: "Rejected",
};

export const RESIDENT_STATUS_LABELS = {
  prospect: "Prospect",
  active: "Active",
  notice: "On notice",
  checked_out: "Checked out",
} as const;

/**
 * A phone number as E.164 (`+919876543210`), Indian numbers by default: a bare 10-digit mobile
 * (starting 6-9), with a leading 0, or with 91 in front become `+91…`. Spaces, dashes, dots
 * and brackets are ignored. Anything else must carry its own `+` and country code. `null` when
 * it is not a plausible number.
 */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "" || /[^\d\s+().-]/.test(trimmed)) return null;
  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (!hasPlus) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (/^0[6-9]\d{9}$/.test(digits)) digits = `91${digits.slice(1)}`;
    else if (/^[6-9]\d{9}$/.test(digits)) digits = `91${digits}`;
    else if (!/^91[6-9]\d{9}$/.test(digits)) return null;
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  // An Indian number is exactly 10 digits after 91 and starts 6-9.
  if (digits.startsWith("91") && !/^91[6-9]\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

/** `+91 98••• ••210`: enough to recognise a candidate, not enough to call them. */
export function maskPhone(e164: string): string {
  if (e164.length < 7) return "••••";
  return `${e164.slice(0, 3)}${"•".repeat(Math.max(e164.length - 6, 2))}${e164.slice(-3)}`;
}

/** Lower case, accents removed, runs of spaces collapsed: the key of duplicate review. */
export function normalizeName(input: string): string {
  return input.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The last 4 characters of an ID number, upper case; never more is kept (N6). */
export function lastFour(input: string): string {
  return input.replace(/\s+/g, "").slice(-4).toUpperCase();
}
