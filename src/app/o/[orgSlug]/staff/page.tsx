import type { Metadata } from "next";
import { InvitationActions } from "@/components/staff/invitation-actions";
import { InviteStaffForm } from "@/components/staff/invite-staff-form";
import { MemberActions } from "@/components/staff/member-actions";
import { ScopeControl } from "@/components/staff/scope-control";
import { scopeLabel } from "@/lib/scope-label";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { notFound } from "next/navigation";
import { assignableRoles, getPageCtx, listStaff, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import {
  changeMemberRoleAction,
  inviteStaffAction,
  resendInvitationAction,
  revokeInvitationAction,
  revokeMemberAction,
  setMemberPropertiesAction,
} from "./actions";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { cn } from "@/lib/utils";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/staff">): Promise<Metadata> {
  // Behind the same checks as the page (R15): the not-found page names nothing.
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "staff.manage")) notFound();
  return { title: "Staff" };
}

const dateTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE });

/** The management shell (ticket 05) provides <main>; this is the page's own column. */
function Main({ children }: { children: React.ReactNode }) {
  return <div className="max-w-5xl">{children}</div>;
}

/**
 * Staff (spec "Staff", `staff.manage`): members with their role, status, MFA and last activity;
 * pending invitations with re-send and revoke; the invite form offers the roles the viewer may
 * give. Members without `staff.manage` get the not-found page, as for every section their
 * sidebar doesn't show (ticket 05).
 */
export default async function StaffPage({ params }: PageProps<"/o/[orgSlug]/staff">) {
  const ctx = await getPageCtx((await params).orgSlug);
  // Ticket 05's convention for sections a role doesn't have (AC16): the not-found page. The
  // actions themselves answer FORBIDDEN (listStaff/inviteStaff authorise again).
  if (!roleAllows(ctx.role, "staff.manage")) notFound();
  const staff = await listStaff(ctx);
  const manageable = assignableRoles(ctx.role);
  const { properties } = await listProperties(ctx);

  return (
    <Main>
      <PageHeader
        title="Staff"
        subtitle={<>Invite people to {ctx.orgName} and see who has access.</>}
      />

      <section aria-labelledby="invite-heading" className="mt-10 max-w-md">
        <h2 id="invite-heading" className="font-heading text-xl font-semibold">
          Invite a member of staff
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          They get an email with a link that works once and expires.
        </p>
        <div className="mt-5">
          <InviteStaffForm
            orgSlug={ctx.orgSlug}
            roles={assignableRoles(ctx.role)}
            submit={inviteStaffAction}
          />
        </div>
      </section>

      <section aria-labelledby="pending-heading" className="mt-12">
        <h2 id="pending-heading" className="font-heading text-xl font-semibold">
          Pending invitations
        </h2>
        {staff.invitations.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No pending invitations.</p>
        ) : (
          <div className={cn(tableClasses.panel, "mt-4")}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  <th scope="col" className={tableClasses.th}>
                    Email
                  </th>
                  <th scope="col" className={tableClasses.th}>
                    Role
                  </th>
                  <th scope="col" className={tableClasses.th}>
                    Expires
                  </th>
                  <th scope="col" className={tableClasses.th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {staff.invitations.map((invitation) => (
                  <tr key={invitation.id} className={tableClasses.row}>
                    <td className={cn(tableClasses.cell, "break-all")}>{invitation.email}</td>
                    <td className={tableClasses.cell}>{ORG_ROLE_LABELS[invitation.role]}</td>
                    <td className={tableClasses.cell}>
                      {invitation.expired ? (
                        <Badge variant="outline">Expired</Badge>
                      ) : (
                        date.format(invitation.expiresAt)
                      )}
                    </td>
                    <td className={tableClasses.cell}>
                      {assignableRoles(ctx.role).includes(invitation.role) ? (
                        <InvitationActions
                          orgSlug={ctx.orgSlug}
                          invitationId={invitation.id}
                          email={invitation.email}
                          resend={resendInvitationAction}
                          revoke={revokeInvitationAction}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="members-heading" className="mt-12">
        <h2 id="members-heading" className="font-heading text-xl font-semibold">
          Members
        </h2>
        {/* Scrolls sideways on a phone: focusable, so a keyboard can scroll it even when no
            row holds a control (axe scrollable-region-focusable). */}
        <div
          role="group"
          aria-label="Members table"
          tabIndex={0}
          className={cn(tableClasses.panel, "mt-4")}
        >
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  Name
                </th>
                <th scope="col" className={tableClasses.th}>
                  Email
                </th>
                <th scope="col" className={tableClasses.th}>
                  Role
                </th>
                <th scope="col" className={tableClasses.th}>
                  Status
                </th>
                <th scope="col" className={tableClasses.th}>
                  Properties
                </th>
                <th scope="col" className={tableClasses.th}>
                  Two-step sign-in
                </th>
                <th scope="col" className={tableClasses.th}>
                  Last active
                </th>
                <th scope="col" className={tableClasses.th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {staff.members.map((member) => (
                <tr key={member.membershipId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>{member.name}</td>
                  <td className={cn(tableClasses.cell, "break-all")}>{member.email}</td>
                  <td className={tableClasses.cell}>{ORG_ROLE_LABELS[member.role]}</td>
                  <td className={tableClasses.cell}>
                    <Badge variant={member.status === "active" ? "secondary" : "outline"}>
                      {member.status === "active" ? "Active" : "Revoked"}
                    </Badge>
                  </td>
                  <td className={tableClasses.cell}>
                    {member.role === "owner" || member.role === "admin"
                      ? "All properties"
                      : scopeLabel(member.allProperties, member.propertyIds)}
                  </td>
                  <td className={tableClasses.cell}>{member.mfaEnabled ? "On" : "Off"}</td>
                  <td className={tableClasses.cell}>
                    {member.lastActiveAt ? dateTime.format(member.lastActiveAt) : "Never"}
                  </td>
                  <td className={tableClasses.cell}>
                    {/* Row actions for active members the viewer may manage (admin: not an
                        owner), never on the viewer's own rows (the service still guards). */}
                    {member.status === "active" &&
                    member.userId !== ctx.userId &&
                    manageable.includes(member.role) ? (
                      <div className="flex flex-wrap gap-2">
                        {member.role !== "owner" && member.role !== "admin" ? (
                          <ScopeControl
                            orgSlug={ctx.orgSlug}
                            member={{
                              membershipId: member.membershipId,
                              name: member.name,
                              allProperties: member.allProperties,
                              propertyIds: member.propertyIds,
                            }}
                            properties={properties}
                            submit={setMemberPropertiesAction}
                          />
                        ) : null}
                        <MemberActions
                          orgSlug={ctx.orgSlug}
                          member={{
                            membershipId: member.membershipId,
                            name: member.name,
                            role: member.role,
                          }}
                          roles={manageable}
                          changeRole={changeMemberRoleAction}
                          revoke={revokeMemberAction}
                        />
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Main>
  );
}
