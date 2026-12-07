import Image from "next/image";
import { Wordmark } from "@/components/brand/wordmark";
import { ThemeSwitch } from "@/components/theme/theme-switch";

/**
 * Account pages: sign-in, sign-up, verification, password reset, invitations and the signed-in
 * account security pages (brand-jostel AC9). From 1024 px a photograph fills the page, the
 * wordmark and one line on its left and the form on a frosted panel on its right; below that the
 * photograph is a slim band above the form (dropped under 640 px so the form stays above the
 * fold). A page that renders `<AuthPlain />` (the account security pages) keeps the photograph
 * and the panel's place, and gets a solid card in place of the frosted one, so its longer
 * content stays readable. That class is written out in full: Tailwind only generates a class it
 * can read as one literal token.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="group/auth relative flex flex-1 flex-col lg:min-h-dvh lg:flex-row">
      <header className="relative hidden h-32 shrink-0 overflow-hidden bg-[#0b2a24] text-white sm:block lg:absolute lg:inset-0 lg:h-auto">
        <Image
          src="/landing/hero-room.webp"
          alt=""
          fill
          priority
          sizes="100vw"
          className="object-cover"
        />
        <div aria-hidden="true" className="absolute inset-0 bg-black/55 lg:bg-black/45" />
        {/* From 1024 px the text column is as tall as the screen and sticks to it, so the line
            stays in view however long the form is. */}
        <div className="relative flex h-full flex-col justify-between px-10 py-6 lg:sticky lg:top-0 lg:h-dvh lg:w-1/2 lg:justify-start lg:px-14 lg:py-10">
          <Wordmark className="text-white" />
          <p className="hidden max-w-[16ch] font-display text-[clamp(2.25rem,4.2vw,4rem)] leading-[1.04] tracking-[-0.01em] text-balance italic lg:my-auto lg:block">
            Every bed, every resident, in one place.
          </p>
          {/* From 1024 px the theme switch lives here, under the line, not in the form card. */}
          <div className="hidden lg:flex">
            <ThemeSwitch />
          </div>
          <p className="text-sm text-white/90 lg:hidden">
            Jostel keeps beds, residents, billing and maintenance for hostels and PGs in one place.
          </p>
        </div>
      </header>
      <div className="relative flex min-w-0 flex-1 flex-col lg:ml-auto lg:flex-none lg:basis-1/2 lg:items-center lg:justify-center lg:p-6">
        <div className="flex w-full flex-1 flex-col px-5 py-6 sm:px-10 lg:max-w-[34rem] lg:flex-none lg:rounded-banner lg:border lg:border-border/60 lg:px-10 lg:py-9 group-not-has-[[data-auth-plain]]/auth:lg:bg-background/85 group-not-has-[[data-auth-plain]]/auth:lg:backdrop-blur-xl group-has-[[data-auth-plain]]/auth:lg:bg-card">
          <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col lg:max-w-none">
            <div className="sm:hidden">
              <Wordmark />
            </div>
            <main
              id="main-content"
              tabIndex={-1}
              className="flex flex-1 flex-col justify-center py-10 outline-none sm:py-14 lg:py-0"
            >
              {children}
            </main>
            {/* Below 1024 px the switch closes the column. */}
            <footer className="flex items-center justify-between gap-4 lg:hidden">
              <ThemeSwitch />
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
