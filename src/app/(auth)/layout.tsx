import Image from "next/image";
import { Wordmark } from "@/components/brand/wordmark";
import { ThemeSwitch } from "@/components/theme/theme-switch";

const PLAIN = "group-has-[[data-auth-plain]]/auth";

/**
 * Account pages: sign-in, sign-up, verification, password reset, invitations and the signed-in
 * account security pages (brand-jostel AC9). From 1024 px a photograph fills the page, the
 * wordmark and one line on its left and the form on a frosted panel on its right; below that the
 * photograph is a slim band above the form (dropped under 640 px so the form stays above the
 * fold). A page that renders `<AuthPlain />` (the account security pages) drops the photograph
 * and gets a wider column.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="group/auth relative flex flex-1 flex-col lg:flex-row">
      <header
        className={`relative hidden h-32 shrink-0 overflow-hidden bg-[#0b2a24] text-white sm:block lg:absolute lg:inset-0 lg:h-auto ${PLAIN}:hidden`}
      >
        <Image
          src="/landing/hero-room.webp"
          alt=""
          fill
          priority
          sizes="100vw"
          className="object-cover"
        />
        <div aria-hidden="true" className="absolute inset-0 bg-black/55 lg:bg-black/45" />
        <div className="relative flex h-full flex-col justify-between px-10 py-6 lg:w-1/2 lg:px-14 lg:py-12">
          <Wordmark className="text-white" />
          <p className="hidden max-w-[22ch] font-heading text-5xl leading-[1.02] font-semibold tracking-[-0.03em] lg:block xl:text-6xl">
            Every bed, every resident, in one place.
          </p>
          <p className="text-sm text-white/90 lg:hidden">
            Jostel keeps beds, residents, billing and maintenance for hostels and PGs in one place.
          </p>
        </div>
      </header>
      <div
        className={`relative flex min-w-0 flex-1 flex-col lg:ml-auto lg:flex-none lg:basis-1/2 lg:items-center lg:justify-center lg:p-6 ${PLAIN}:lg:basis-full ${PLAIN}:lg:p-0`}
      >
        <div
          className={`flex w-full flex-1 flex-col px-5 py-6 sm:px-10 lg:max-w-[30rem] lg:flex-none lg:rounded-banner lg:border lg:border-border/60 lg:px-10 lg:py-8 group-not-has-[[data-auth-plain]]/auth:lg:bg-background/85 group-not-has-[[data-auth-plain]]/auth:lg:backdrop-blur-xl ${PLAIN}:lg:max-w-none ${PLAIN}:lg:flex-1 ${PLAIN}:lg:border-0`}
        >
          <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col group-has-[[data-auth-plain]]/auth:max-w-xl">
            <div className={`sm:hidden ${PLAIN}:hidden`}>
              <Wordmark />
            </div>
            <div className={`hidden ${PLAIN}:block`}>
              <Wordmark />
            </div>
            <main
              id="main-content"
              tabIndex={-1}
              className="flex flex-1 flex-col justify-center py-10 outline-none sm:py-14 lg:py-8"
            >
              {children}
            </main>
            <footer className="flex items-center justify-between gap-4">
              <ThemeSwitch />
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
