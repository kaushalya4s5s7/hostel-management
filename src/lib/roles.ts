/**
 * Roles (GLOSSARY, doc 03 §3.5). Organisation roles live on memberships; platform roles are
 * global and belong to the operator's own staff (feature 13).
 */
export const ORG_ROLES = [
  "owner",
  "admin",
  "warden",
  "accountant",
  "maintenance",
  "resident",
] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const PLATFORM_ROLES = ["platform_admin", "support_operator"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/** Roles whose holders must enrol TOTP, so their passwords may be 8+ characters (ADR-004). */
export const MFA_REQUIRED_ORG_ROLES: readonly OrgRole[] = ["owner", "admin"];

export const MEMBERSHIP_STATUSES = ["active", "revoked"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** How a role is named on screen (GLOSSARY). */
export const ORG_ROLE_LABELS: Readonly<Record<OrgRole, string>> = {
  owner: "Owner",
  admin: "Admin",
  warden: "Warden",
  accountant: "Accountant",
  maintenance: "Maintenance",
  resident: "Resident",
};
