import { ManagementFrame } from "@/components/shell/management-frame";
import { managementNav } from "@/components/shell/nav-items";
import { SubscriptionBanner } from "@/components/shell/subscription-banner";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { systemClock } from "@/server/adapters/clock";
import { getPageCtx, getPageUser, roleAllows } from "@/server/identity";
import { switchActiveRoleAction } from "./actions";

/**
 * The management shell of an organisation (spec "Shells", AC16). getPageCtx is cached per
 * render, so this layout and its page share one lookup; a non-member (or a resident: they work
 * under /portal) gets the not-found page, identical to an unknown slug. Layouts don't re-render
 * on client navigation, so every page under here calls getPageCtx itself as well.
 */
export default async function OrganizationLayout({
  children,
  params,
}: LayoutProps<"/o/[orgSlug]">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const user = await getPageUser();
  return (
    <ManagementFrame
      orgName={ctx.orgName}
      isDemo={ctx.isDemo}
      roleLabel={ORG_ROLE_LABELS[ctx.role]}
      items={managementNav(ctx.orgSlug, (permission) => roleAllows(ctx.role, permission))}
      user={user}
      menuLinks={
        roleAllows(ctx.role, "support.open")
          ? [{ label: "Plan and usage", href: `/o/${ctx.orgSlug}/plan` }]
          : []
      }
      banner={
        <SubscriptionBanner
          orgSlug={ctx.orgSlug}
          status={ctx.subscriptionStatus}
          endsAt={ctx.subscriptionEndsAt}
          readOnlyFrom={ctx.subscriptionReadOnlyFrom}
          now={systemClock.now()}
        />
      }
      roles={{
        orgSlug: ctx.orgSlug,
        activeMembershipId: ctx.membershipId,
        memberships: ctx.memberships,
        switchRole: switchActiveRoleAction,
      }}
    >
      {children}
    </ManagementFrame>
  );
}
