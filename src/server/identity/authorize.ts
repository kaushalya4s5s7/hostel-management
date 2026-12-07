import type { OrgRole } from "@/lib/roles";
import { AppError } from "../errors";
import type { EffectiveStatus } from "../subscriptions/status";
import {
  grantOf,
  isWrite,
  ownershipOf,
  SUPPORT_VIEW_PERMISSIONS,
  type Permission,
} from "./permissions";

/** `all_properties`, or the explicit list (empty: no property). */
export type PropertyScope = "all" | readonly string[];

/** What authorize() needs from the request context (getCtx's `Ctx` satisfies it). */
export interface AuthzCtx {
  userId: string;
  orgId: string;
  role: OrgRole;
  membershipId: string;
  propertyScope: PropertyScope;
  /**
   * The organisation's effective subscription status (F17.3). `read_only` and `closed` refuse
   * every write permission. Absent only in pure unit tests; a `Ctx` always carries it.
   */
  subscriptionStatus?: EffectiveStatus;
  /**
   * Set for a platform operator acting under an owner's support access grant (F17.3): only the
   * view permissions of `SUPPORT_VIEW_PERMISSIONS`, never a write.
   */
  support?: { until: Date };
  /**
   * Set only by the resident portal's context (ADR-029): `ended` hides everything of the
   * organisation, `former` makes the resident's writes read-only except paying and disputing.
   */
  portalAccess?: "current" | "former" | "ended";
}

/**
 * The record an action touches, as far as authorisation cares. `propertyId` is absent or null
 * for organisation-wide records; `residentUserId` names the resident a record belongs to;
 * `assigneeMembershipId` the member a ticket or task is assigned to.
 */
export interface Resource {
  orgId: string;
  propertyId?: string | null;
  residentUserId?: string | null;
  assigneeMembershipId?: string | null;
}

/** How much of the permission the caller holds: everything in scope, or only own records. */
export type Access = "all" | "own";

const NOT_FOUND_MESSAGE = "We couldn't find that.";
const READ_ONLY_MESSAGE =
  "This organisation is read-only because its plan has lapsed. You can still view and export everything; renew the plan to make changes.";
const CLOSED_MESSAGE =
  "This organisation is closed. Its records are read-only until its data is deleted; the owner can reopen it from Account & data before then.";
const FORBIDDEN_MESSAGE = "Your role doesn't allow this.";
const FORMER_MESSAGE = "Your stay has ended, so this is read-only.";
/** The writes a former resident keeps: paying what they owe and disputing the settlement. */
const FORMER_WRITES: readonly Permission[] = ["payment.record", "checkout.manage"];

export function inPropertyScope(scope: PropertyScope, propertyId: string): boolean {
  return scope === "all" || scope.includes(propertyId);
}

function owns(ctx: AuthzCtx, resource: Resource): boolean {
  const ownership = ownershipOf(ctx.role);
  if (ownership === "self") return resource.residentUserId === ctx.userId;
  if (ownership === "assigned") return resource.assigneeMembershipId === ctx.membershipId;
  return false;
}

/**
 * Whether the record exists for this member at all. Another organisation's record, a property
 * outside the member's scope, and for a resident anything that isn't theirs are invisible:
 * the answer is NOT_FOUND, never FORBIDDEN, so ids can't be probed (doc 03 §3.6). A resident's
 * own records are visible wherever they live: ownership, not property scope, decides.
 */
function visible(ctx: AuthzCtx, resource: Resource): boolean {
  if (resource.orgId !== ctx.orgId) return false;
  if (ownershipOf(ctx.role) === "self") return owns(ctx, resource);
  return !resource.propertyId || inPropertyScope(ctx.propertyScope, resource.propertyId);
}

/**
 * The one authorisation check (doc 03 §3.5, doc 05 §5.5, ADR-005), called by every server
 * action, route handler, export and job after getCtx(). Pure: the matrix, the property scope
 * and ownership. Throws `AppError("NOT_FOUND")` for a record the member can't see and
 * `AppError("FORBIDDEN")` for one they can see without the permission (or, without a record,
 * for a permission the role doesn't hold).
 *
 * A write permission on a `read_only` or `closed` subscription throws `ORG_READ_ONLY` (F17.3),
 * after the visibility check and before the grant.
 *
 * Returns `"own"` for a ◐ permission: without a record, the caller's query must then filter to
 * the member's own records (resident ⇢ own, maintenance ⇢ assigned).
 */
export function authorize(ctx: AuthzCtx, permission: Permission, resource?: Resource): Access {
  if (resource && !visible(ctx, resource)) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
  // ADR-029: past the retention window nothing of the organisation is visible to the resident.
  if (ctx.portalAccess === "ended") throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
  if (ctx.support && !SUPPORT_VIEW_PERMISSIONS.includes(permission)) {
    throw new AppError("FORBIDDEN", "Support access is read-only and limited to viewing.");
  }
  if (
    (ctx.subscriptionStatus === "read_only" || ctx.subscriptionStatus === "closed") &&
    isWrite(permission)
  ) {
    throw new AppError(
      "ORG_READ_ONLY",
      ctx.subscriptionStatus === "closed" ? CLOSED_MESSAGE : READ_ONLY_MESSAGE,
    );
  }
  // ADR-029, after the organisation's own state: a former resident's other writes are refused.
  if (ctx.portalAccess === "former" && isWrite(permission) && !FORMER_WRITES.includes(permission)) {
    throw new AppError("FORBIDDEN", FORMER_MESSAGE);
  }
  const grant = grantOf(ctx.role, permission);
  if (grant === "none") throw new AppError("FORBIDDEN", FORBIDDEN_MESSAGE);
  if (grant === "all") return "all";
  if (resource && !owns(ctx, resource)) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
  return "own";
}
