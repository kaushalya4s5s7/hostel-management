import type { OrgRole, PlatformRole } from "@/lib/roles";

/**
 * The permission matrix of doc 03 §3.5 (PRD §7, ADR-005) as data. Deny by default: a role has
 * a permission only where a cell says so. `authorize.test.ts` parses doc 03 and compares every
 * cell, so this table and the design can't drift apart.
 *
 * - `all`: allowed within the member's property scope (●)
 * - `own`: own records / own assignments only (◐), see `ownershipOf`
 * - `none`: denied (—)
 *
 * Qualifiers in the doc that are not a grant of their own are enforced where they apply:
 * `staff.manage` "≤ admin" by `assignableRoles` (invitations, role changes); warden's
 * `report.export` "ops only" because finance reports also need `report.finance`; accountant's
 * `import.manage` "balances" by `src/server/imports/` (`roleMayImport`).
 */
export type Grant = "all" | "own" | "none";

export const PERMISSIONS = [
  "org.owner",
  "staff.manage",
  "property.manage",
  "property.view",
  "inventory.manage",
  "inventory.condition",
  "resident.view",
  "resident.manage",
  "resident.verify",
  "document.identity.view",
  "allocation.manage",
  "allocation.checkin",
  "stay.backdate",
  "billing.configure",
  "billing.run",
  "billing.invoice",
  "billing.adjust",
  "payment.reverse",
  "payment.record",
  "reconciliation.manage",
  "ledger.view",
  "checkout.manage",
  "settlement.approve",
  "settlement.refund",
  "expense.manage",
  "report.finance",
  "report.operations",
  "report.export",
  "ticket.manage",
  "task.manage",
  "announcement.publish",
  "import.manage",
  "audit.view",
  "support.open",
  // feature 8 (maintenance)
  "ticket.view",
  "task.view",
  // communications
  "announcement.view",
  // subscriptions part 2
  "org.export",
  "org.close",
  // checkout-and-settlement (wave 7 track C)
  "checkout.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

type Row = Record<OrgRole, Grant>;

/** Columns in doc order: owner, admin, warden, accountant, maintenance, resident. */
function row(
  owner: Grant,
  admin: Grant,
  warden: Grant,
  accountant: Grant,
  maintenance: Grant,
  resident: Grant,
): Row {
  return { owner, admin, warden, accountant, maintenance, resident };
}

const A = "all";
const O = "own";
const N = "none";

export const PERMISSION_MATRIX: Readonly<Record<Permission, Readonly<Row>>> = {
  "org.owner": row(A, N, N, N, N, N),
  "staff.manage": row(A, A, N, N, N, N),
  "property.manage": row(A, A, N, N, N, N),
  "property.view": row(A, A, A, A, A, N),
  "inventory.manage": row(A, A, N, N, N, N),
  "inventory.condition": row(A, A, A, N, A, N),
  "resident.view": row(A, A, A, A, N, O),
  "resident.manage": row(A, A, A, N, N, O),
  "resident.verify": row(A, A, N, N, N, O),
  "document.identity.view": row(A, A, N, N, N, O),
  "allocation.manage": row(A, A, A, N, N, N),
  "allocation.checkin": row(A, A, A, N, N, N),
  "stay.backdate": row(A, A, N, N, N, N),
  "billing.configure": row(A, A, N, A, N, N),
  "billing.run": row(A, A, N, A, N, N),
  "billing.invoice": row(A, A, N, A, N, N),
  "billing.adjust": row(A, N, N, A, N, N),
  "payment.reverse": row(A, N, N, A, N, N),
  "payment.record": row(A, A, N, A, N, O),
  "reconciliation.manage": row(A, N, N, A, N, N),
  "ledger.view": row(A, A, N, A, N, O),
  "checkout.manage": row(A, A, A, N, N, O),
  "settlement.approve": row(A, N, N, A, N, N),
  "settlement.refund": row(A, N, N, A, N, N),
  "expense.manage": row(A, N, N, A, N, N),
  "report.finance": row(A, N, N, A, N, N),
  "report.operations": row(A, A, A, A, N, N),
  "report.export": row(A, A, A, A, N, N),
  "ticket.manage": row(A, A, A, N, O, O),
  "task.manage": row(A, A, A, N, O, N),
  "announcement.publish": row(A, A, A, N, N, N),
  "import.manage": row(A, A, N, A, N, N),
  "audit.view": row(A, A, N, N, N, N),
  "support.open": row(A, A, N, N, N, N),
  // feature 8 (maintenance): read permissions, so a read-only organisation still sees its
  // tickets and tasks (F17.3). Maintenance sees assigned work only, a resident own tickets.
  "ticket.view": row(A, A, A, N, O, O),
  "task.view": row(A, A, A, N, O, N),
  // communications: a read permission, so a read-only organisation still sees its
  // announcements and their delivery log (F17.3). Not in SUPPORT_VIEW_PERMISSIONS.
  "announcement.view": row(A, A, A, N, N, N),
  // subscriptions part 2
  "org.export": row(A, N, N, N, N, N),
  "org.close": row(A, N, N, N, N, N),
  // checkout-and-settlement: a read permission so a read-only organisation still sees notices
  "checkout.view": row(A, A, A, A, N, O),
};

/**
 * Whether each permission reads or writes (F17.3, AC5). While a subscription is `read_only` or
 * `closed`, `authorize()` refuses every `write` permission with `ORG_READ_ONLY`; `read`
 * permissions (viewing, exporting, opening a support case) stay allowed, so a lapsed
 * organisation never loses sight of its residents' and safety records. `Record<Permission, …>`
 * makes an unclassified permission a type error; `permissions.test.ts` pins the list.
 */
export type PermissionKind = "read" | "write";

export const PERMISSION_KIND: Readonly<Record<Permission, PermissionKind>> = {
  "org.owner": "write",
  "staff.manage": "write",
  "property.manage": "write",
  "property.view": "read",
  "inventory.manage": "write",
  "inventory.condition": "write",
  "resident.view": "read",
  "resident.manage": "write",
  "resident.verify": "write",
  "document.identity.view": "read",
  "allocation.manage": "write",
  "allocation.checkin": "write",
  "stay.backdate": "write",
  "billing.configure": "write",
  "billing.run": "write",
  "billing.invoice": "write",
  "billing.adjust": "write",
  "payment.reverse": "write",
  "payment.record": "write",
  "reconciliation.manage": "write",
  "ledger.view": "read",
  "checkout.manage": "write",
  "settlement.approve": "write",
  "settlement.refund": "write",
  "expense.manage": "write",
  "report.finance": "read",
  "report.operations": "read",
  "report.export": "read",
  "ticket.manage": "write",
  "task.manage": "write",
  "announcement.publish": "write",
  "import.manage": "write",
  "audit.view": "read",
  "support.open": "read",
  // feature 8 (maintenance)
  "ticket.view": "read",
  "task.view": "read",
  // communications
  "announcement.view": "read",
  // subscriptions part 2: the organisation export is a read, so it works in grace, read-only
  // and closed (F17.3); never in SUPPORT_VIEW_PERMISSIONS.
  "org.export": "read",
  // `read` means "allowed while read-only or closed", as for `support.open`: closing and
  // reopening change only the organisation's lifecycle, never its records, and reopening must
  // work while the organisation is closed.
  "org.close": "read",
  // checkout-and-settlement
  "checkout.view": "read",
};

/**
 * What a support operator may use inside an organisation that granted them access (F17.3):
 * viewing only. Never `document.identity.view`, never exports, never any write.
 */
export const SUPPORT_VIEW_PERMISSIONS: readonly Permission[] = [
  "property.view",
  "resident.view",
  "ledger.view",
  "report.finance",
  "report.operations",
  "audit.view",
  "checkout.view",
];

export function isWrite(permission: Permission): boolean {
  return PERMISSION_KIND[permission] === "write";
}

export function grantOf(role: OrgRole, permission: Permission): Grant {
  return PERMISSION_MATRIX[permission][role];
}

/**
 * Whether a role holds a permission at all (all or own). Navigation shows a section only to the
 * roles that may use it (AC16); authorize() still decides each request.
 */
export function roleAllows(role: OrgRole, permission: Permission): boolean {
  return grantOf(role, permission) !== "none";
}

/**
 * What "own" (◐) means for a role (doc 05 §5.5): a resident's own records
 * (`residents.user_id = ctx.userId`), a maintenance member's assignments
 * (`assignee = ctx.membershipId`). Other roles hold no ◐ cell.
 */
export type Ownership = "self" | "assigned";

export function ownershipOf(role: OrgRole): Ownership | null {
  if (role === "resident") return "self";
  if (role === "maintenance") return "assigned";
  return null;
}

/**
 * Roles a member may grant through invitations and role changes (`staff.manage` "≤ admin"):
 * an owner any staff role, an admin up to admin. Residents are invited by feature 3.
 */
export function assignableRoles(role: OrgRole): readonly OrgRole[] {
  if (role === "owner") return ["owner", "admin", "warden", "accountant", "maintenance"];
  if (role === "admin") return ["admin", "warden", "accountant", "maintenance"];
  return [];
}

/**
 * Platform roles sit outside organisation scope (doc 03 §3.5); feature 13 uses them. Support
 * operators reach organisation data only through an active support access grant (F17.3).
 */
export const PLATFORM_PERMISSIONS = ["platform.manage", "support.case"] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

const PLATFORM_MATRIX: Readonly<Record<PlatformRole, readonly PlatformPermission[]>> = {
  platform_admin: ["platform.manage", "support.case"],
  support_operator: ["support.case"],
};

export function platformAllows(
  roles: readonly PlatformRole[],
  permission: PlatformPermission,
): boolean {
  return roles.some((role) => PLATFORM_MATRIX[role].includes(permission));
}
