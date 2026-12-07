import { ManagementFrame } from "@/components/shell/management-frame";
import { managementNav, supportNavAllows } from "@/components/shell/nav-items";
import { SubscriptionBanner, SupportAccessBanner } from "@/components/shell/subscription-banner";
import { ClosedNotice } from "@/components/subscriptions/closed-notice";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { systemClock } from "@/server/adapters/clock";
import { getPageCtx, getPageUser, roleAllows, SUPPORT_VIEW_PERMISSIONS } from "@/server/identity";
import { unreadCount } from "@/server/communications";
import { recordSupportAccess } from "@/server/support";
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
  // A platform operator under a support access grant: audited once an hour, read-only.
  if (ctx.support) await recordSupportAccess(ctx);
  const allows = (permission: Parameters<typeof roleAllows>[1]) =>
    ctx.support
      ? supportNavAllows(permission, SUPPORT_VIEW_PERMISSIONS)
      : roleAllows(ctx.role, permission);
  return (
    <ManagementFrame
      orgName={ctx.orgName}
      isDemo={ctx.isDemo}
      roleLabel={ctx.support ? "Support (read-only)" : ORG_ROLE_LABELS[ctx.role]}
      items={managementNav(ctx.orgSlug, allows)}
      user={user}
      menuLinks={[
        ...(!ctx.support && roleAllows(ctx.role, "support.open")
          ? [
              { label: "Plan and usage", href: `/o/${ctx.orgSlug}/plan` },
              { label: "Help", href: `/o/${ctx.orgSlug}/support` },
            ]
          : []),
        ...(!ctx.support && roleAllows(ctx.role, "org.owner")
          ? [{ label: "Support access", href: `/o/${ctx.orgSlug}/support/access` }]
          : []),
        // subscriptions part 2
        ...(!ctx.support && roleAllows(ctx.role, "org.export")
          ? [{ label: "Account & data", href: `/o/${ctx.orgSlug}/account` }]
          : []),
      ]}
      inboxUnread={await unreadCount(ctx)}
      banner={
        <>
          {ctx.support ? <SupportAccessBanner until={ctx.support.until} /> : null}
          {ctx.subscriptionStatus === "closed" ? (
            <ClosedNotice
              orgName={ctx.orgName}
              closedAt={ctx.closedAt}
              purgeAfter={ctx.purgeAfter}
              reopenHref={
                roleAllows(ctx.role, "org.close") ? `/o/${ctx.orgSlug}/account` : undefined
              }
            />
          ) : (
            <SubscriptionBanner
              orgSlug={ctx.orgSlug}
              status={ctx.subscriptionStatus}
              endsAt={ctx.subscriptionEndsAt}
              readOnlyFrom={ctx.subscriptionReadOnlyFrom}
              now={systemClock.now()}
            />
          )}
        </>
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
