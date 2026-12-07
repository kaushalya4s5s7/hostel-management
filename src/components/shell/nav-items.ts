import type { Permission } from "@/server/identity";

/** Icon names, mapped to lucide icons by the client components (components can't cross). */
export type NavIcon =
  | "overview"
  | "properties"
  | "residents"
  | "staff"
  | "activity"
  | "security"
  | "home"
  | "profile"
  // feature 8 (maintenance)
  | "maintenance"
  | "complaints"
  // billing
  | "billing"
  | "payments"
  // communications
  | "announcements"
  | "inbox"
  // payments
  | "payments"
  // dashboard-and-reports
  | "reports"
  | "expenses"
  // checkout-and-settlement
  | "checkout"
  // bulk-import
  | "imports";

export interface NavItem {
  label: string;
  href: string;
  icon: NavIcon;
  /** Current only on this exact path (a section's start page), not on its sub-pages. */
  exact?: boolean;
  /** Further path prefixes on which this item is current (a section spread over several roots). */
  also?: readonly string[];
}

interface Section {
  label: string;
  icon: NavIcon;
  /** Under `/o/<slug>`, or an absolute path for pages outside the organisation. */
  path: string;
  inOrg: boolean;
  /** The permission a role needs to see the section; null for everyone. */
  permission: Permission | null;
}

/*
 * The management sections that exist now (spec "Shells", doc 05 §5.12). Later features add
 * theirs here; a section a role can't use is not shown at all (never shown disabled).
 */
const SECTIONS: readonly Section[] = [
  { label: "Overview", icon: "overview", path: "", inOrg: true, permission: null },
  {
    label: "Properties",
    icon: "properties",
    path: "/properties",
    inOrg: true,
    permission: "property.view",
  },
  // --- track A (residents) ---
  {
    label: "Residents",
    icon: "residents",
    path: "/residents",
    inOrg: true,
    permission: "resident.view",
  },
  // --- end track A ---
  { label: "Staff", icon: "staff", path: "/staff", inOrg: true, permission: "staff.manage" },
  {
    label: "Activity",
    icon: "activity",
    path: "/activity",
    inOrg: true,
    permission: "audit.view",
  },
  // feature 8 (maintenance)
  {
    label: "Maintenance",
    icon: "maintenance",
    path: "/maintenance",
    inOrg: true,
    permission: "ticket.view",
  },
  // billing
  {
    label: "Billing",
    icon: "billing",
    path: "/billing",
    inOrg: true,
    permission: "ledger.view",
  },
  // payments
  {
    label: "Payments",
    icon: "payments",
    path: "/payments",
    inOrg: true,
    permission: "ledger.view",
  },
  // communications
  {
    label: "Announcements",
    icon: "announcements",
    path: "/announcements",
    inOrg: true,
    permission: "announcement.view",
  },
  { label: "Inbox", icon: "inbox", path: "/inbox", inOrg: true, permission: null },
  // dashboard-and-reports
  {
    label: "Reports",
    icon: "reports",
    path: "/reports",
    inOrg: true,
    permission: "report.operations",
  },
  {
    label: "Expenses",
    icon: "expenses",
    path: "/expenses",
    inOrg: true,
    permission: "report.finance",
  },
  // checkout-and-settlement
  {
    label: "Checkout",
    icon: "checkout",
    path: "/checkout",
    inOrg: true,
    permission: "checkout.view",
  },
  // bulk-import
  {
    label: "Imports",
    icon: "imports",
    path: "/imports",
    inOrg: true,
    permission: "import.manage",
  },
  {
    label: "Account security",
    icon: "security",
    path: "/account/security",
    inOrg: false,
    permission: null,
  },
];

/** The sidebar of an organisation for a role (`allows` = roleAllows for the active role). */
export function managementNav(
  orgSlug: string,
  allows: (permission: Permission) => boolean,
): NavItem[] {
  return SECTIONS.filter((s) => s.permission === null || allows(s.permission)).map((s) => ({
    label: s.label,
    icon: s.icon,
    href: s.inOrg ? `/o/${orgSlug}${s.path}` : s.path,
    exact: s.inOrg && s.path === "",
  }));
}

/** The resident portal's bottom navigation. */
export const PORTAL_NAV: readonly NavItem[] = [
  { label: "Home", href: "/portal", icon: "home", exact: true },
  // resident-portal: Payments covers invoices and receipts too
  {
    label: "Payments",
    href: "/portal/payments",
    icon: "payments",
    also: ["/portal/invoices", "/portal/receipts"],
  },
  // feature 8 (maintenance)
  { label: "Complaints", href: "/portal/complaints", icon: "complaints" },
  // communications
  { label: "Inbox", href: "/portal/inbox", icon: "inbox" },
  { label: "Profile", href: "/portal/profile", icon: "profile" },
  // checkout-and-settlement: "Moving out" is a link on Profile, not a sixth tab (portal AC14).
];

/** Whether a nav item is the current page (its path, or a page below it unless `exact`). */
export function isCurrent(item: NavItem, pathname: string): boolean {
  const roots = [item.href, ...(item.also ?? [])];
  if (roots.includes(pathname)) return true;
  return !item.exact && roots.some((root) => pathname.startsWith(`${root}/`));
}

/**
 * Whether a support context's navigation shows a section: its view permissions, minus finance
 * (human decision 2026-12-07: support never sees expenses or finance reports, so no dead link).
 */
export function supportNavAllows(
  permission: Permission,
  supportViewPermissions: readonly Permission[],
): boolean {
  return permission !== "report.finance" && supportViewPermissions.includes(permission);
}
