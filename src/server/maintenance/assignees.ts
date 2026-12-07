import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { OrgRole } from "@/lib/roles";
import { db } from "../db/client";
import { memberships, user } from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { type AuthzCtx } from "../identity/authorize";
import { loadProperty } from "../inventory/common";
import { idField, notFound, requireTriage, UUID, type MaintenanceDeps } from "./common";

/*
 * Who may be given work (spec F12.1 assignment, F14.1 tasks): an active member of this
 * organisation, in one of the allowed roles, whose property scope covers the property. Read on
 * `tx`, inside `withTenant` (not `withUser`): RLS shows only this organisation's memberships,
 * so another organisation's membership id is simply not found.
 */

/** Tickets go to maintenance or wardens; tasks may also go to owners and admins. */
export const TICKET_ASSIGNEE_ROLES: readonly OrgRole[] = ["maintenance", "warden"];
export const TASK_ASSIGNEE_ROLES: readonly OrgRole[] = ["owner", "admin", "warden", "maintenance"];

export interface Assignee {
  membershipId: string;
  userId: string;
  name: string;
  role: OrgRole;
}

export const SCOPE_COVERS = (orgId: string, propertyId: string) =>
  sql<boolean>`(${memberships.allProperties} or exists (select 1 from membership_properties mp
      where mp.membership_id = ${memberships.id} and mp.org_id = ${orgId}
        and mp.property_id = ${propertyId}))`;

/** Active members of the organisation in `roles` whose scope covers the property, by name. */
export async function eligibleMembers(
  tx: Transaction,
  orgId: string,
  propertyId: string,
  roles: readonly OrgRole[],
): Promise<Assignee[]> {
  return tx
    .select({
      membershipId: memberships.id,
      userId: memberships.userId,
      name: user.name,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.status, "active"),
        inArray(memberships.role, [...roles]),
        SCOPE_COVERS(orgId, propertyId),
      ),
    )
    .orderBy(asc(user.name), asc(memberships.id));
}

/**
 * One membership for assignment: another organisation's or an unknown id is `NOT_FOUND`; a
 * revoked member, a role outside `roles` (accountant, resident …) or one whose scope doesn't
 * cover the property is `ASSIGNEE_NOT_ELIGIBLE`.
 */
export async function loadEligibleMember(
  tx: Transaction,
  orgId: string,
  membershipId: string,
  propertyId: string,
  roles: readonly OrgRole[],
): Promise<Assignee> {
  if (!UUID.test(membershipId)) throw notFound();
  const [member] = await tx
    .select({
      membershipId: memberships.id,
      userId: memberships.userId,
      name: user.name,
      role: memberships.role,
      status: memberships.status,
      covers: SCOPE_COVERS(orgId, propertyId),
    })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(and(eq(memberships.id, membershipId), eq(memberships.orgId, orgId)));
  if (!member) throw notFound();
  if (member.status !== "active" || !roles.includes(member.role) || !member.covers) {
    throw new AppError(
      "ASSIGNEE_NOT_ELIGIBLE",
      "That person can't take this work. Choose an active member whose properties include this one.",
      { assigneeMembershipId: ["Choose an eligible member."] },
    );
  }
  return {
    membershipId: member.membershipId,
    userId: member.userId,
    name: member.name,
    role: member.role,
  };
}

export const listAssigneesSchema = z.strictObject({
  propertyId: idField,
  /** Who the list is for: tickets go to maintenance and wardens, tasks also to owners and admins. */
  for: z.enum(["ticket", "task"]).default("ticket"),
});

/**
 * The members a triage role may assign a ticket (or a task) of this property to
 * (`ticket.manage`), for the assign form. A property outside the caller's scope is `NOT_FOUND`.
 */
export async function listAssignees(
  ctx: AuthzCtx,
  rawInput: z.input<typeof listAssigneesSchema>,
  deps: MaintenanceDeps = {},
): Promise<Assignee[]> {
  const { propertyId, for: purpose } = listAssigneesSchema.parse(rawInput);
  requireTriage(ctx);
  if (!UUID.test(propertyId)) throw notFound();
  return withTenant(
    ctx,
    async (tx) => {
      await loadProperty(tx, ctx, "property.view", propertyId);
      return eligibleMembers(
        tx,
        ctx.orgId,
        propertyId,
        purpose === "task" ? TASK_ASSIGNEE_ROLES : TICKET_ASSIGNEE_ROLES,
      );
    },
    deps.database ?? db(),
  );
}
