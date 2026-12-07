import { DemoBanner } from "@/components/shell/demo-banner";
import { PortalNav } from "@/components/shell/portal-nav";
import { getPortalCtx } from "@/server/identity";

/**
 * The resident portal shell (spec "Shells", AC16): mobile first, the hostel's name on top and
 * a bottom navigation. The organisation comes from the resident's membership (getPortalCtx,
 * cached per render, so layout and page share one lookup); anyone who isn't a resident gets
 * the not-found page. Pages call getPortalCtx too: layouts don't re-render on navigation.
 */
export default async function PortalLayout({ children }: LayoutProps<"/portal">) {
  const ctx = await getPortalCtx();
  return (
    <div className="flex flex-1 flex-col pb-20">
      <header className="border-b bg-card">
        <div className="mx-auto flex min-h-14 w-full max-w-xl items-center px-4 sm:px-6">
          <p className="truncate font-heading text-lg font-semibold tracking-tight">
            {ctx.orgName}
          </p>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-xl flex-1 px-4 py-8 outline-none sm:px-6"
      >
        {ctx.isDemo ? <DemoBanner className="mb-6 rounded-md border" /> : null}
        {children}
      </main>
      <PortalNav />
    </div>
  );
}
