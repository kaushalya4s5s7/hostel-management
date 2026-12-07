import { WordmarkMark } from "@/components/brand/wordmark";
import { PlatformNav } from "@/components/shell/platform-nav";
import { getPlatformPageCtx } from "@/server/identity";

/**
 * The platform console shell (F17): outside any organisation, for platform roles only. A user
 * without a platform role gets the not-found page, identical to an unknown path. Layouts don't
 * re-render on client navigation, so every page calls getPlatformPageCtx itself as well.
 */
export default async function PlatformLayout({ children }: LayoutProps<"/platform">) {
  const ctx = await getPlatformPageCtx();
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b bg-sidebar">
        <div className="mx-auto flex min-h-14 w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-1 sm:px-6">
          <p className="flex items-center gap-2.5 font-heading text-lg font-semibold tracking-tight">
            <WordmarkMark />
            Platform console
          </p>
          <PlatformNav />
          <p className="ml-auto truncate text-sm text-muted-foreground">{ctx.email}</p>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 outline-none sm:px-6"
      >
        {children}
      </main>
    </div>
  );
}
