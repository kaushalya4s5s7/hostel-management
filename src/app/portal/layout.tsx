import { WordmarkMark } from "@/components/brand/wordmark";
import { DemoBanner } from "@/components/shell/demo-banner";
import { HeaderSignOut } from "@/components/shell/header-sign-out";
import { PortalNav } from "@/components/shell/portal-nav";
import { unreadCount } from "@/server/communications";
import { ClosedNotice } from "@/components/subscriptions/closed-notice";
import { FormerBanner } from "@/components/portal/former-banner";
import { getPortalCtx } from "@/server/identity";

/**
 * The resident portal shell (spec "Shells", AC16): mobile first, the hostel's name on top and
 * a bottom navigation. The organisation comes from the resident's membership (getPortalCtx,
 * cached per render, so layout and page share one lookup); anyone who isn't a resident gets
 * the not-found page. Pages call getPortalCtx too: layouts don't re-render on navigation.
 */
export default async function PortalLayout({ children }: LayoutProps<"/portal">) {
  const ctx = await getPortalCtx({ allowEnded: true });
  const ended = ctx.portalAccess === "ended";
  return (
    <div className={ended ? "flex flex-1 flex-col" : "flex flex-1 flex-col pb-20"}>
      <header className="border-b bg-sidebar">
        <div className="mx-auto flex min-h-14 w-full max-w-xl items-center px-4 sm:px-6">
          <WordmarkMark className="mr-3 shrink-0" />
          <p className="min-w-0 flex-1 truncate font-heading text-lg font-semibold tracking-tight">
            {ctx.orgName}
          </p>
          <HeaderSignOut className="-mr-2 shrink-0" />
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-xl flex-1 px-4 py-8 outline-none sm:px-6"
      >
        {ctx.isDemo ? <DemoBanner className="mb-6" /> : null}
        {ctx.subscriptionStatus === "closed" ? (
          <div className="mb-6">
            <ClosedNotice
              orgName={ctx.orgName}
              closedAt={ctx.closedAt}
              purgeAfter={ctx.purgeAfter}
            />
          </div>
        ) : null}
        {ctx.portalAccess === "former" && ctx.portalExitDate && ctx.portalAccessUntil ? (
          <FormerBanner exitDate={ctx.portalExitDate} accessUntil={ctx.portalAccessUntil} />
        ) : null}
        {children}
      </main>
      {ended ? null : <PortalNav unread={await unreadCount(ctx)} />}
    </div>
  );
}
