import Image from "next/image";
import { BedGrid } from "@/components/brand/bed-grid";
import { Wordmark } from "@/components/brand/wordmark";
import { ThemeSwitch } from "@/components/theme/theme-switch";

/**
 * Account pages: sign-in, sign-up, verification, password reset, invitations and the signed-in
 * account security pages. Two columns from 1024 px (form left, photo panel right), one below.
 * A page that renders `<AuthPlain />` (the account security pages) drops the photo panel and
 * gets a wider column.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="group/auth flex flex-1 lg:p-4">
      <div className="flex min-w-0 flex-1 flex-col px-5 py-6 sm:px-10 lg:px-14 lg:py-8">
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col group-has-[[data-auth-plain]]/auth:max-w-xl">
          <header>
            <Wordmark />
          </header>
          <main
            id="main-content"
            tabIndex={-1}
            className="flex flex-1 flex-col justify-center py-10 outline-none sm:py-14"
          >
            {children}
          </main>
          <footer className="flex items-center justify-between gap-4">
            <ThemeSwitch />
          </footer>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="relative hidden w-1/2 shrink-0 overflow-hidden rounded-banner bg-[#0b2a24] lg:block lg:group-has-[[data-auth-plain]]/auth:hidden"
      >
        <Image src="/landing/hero-room.webp" alt="" fill sizes="50vw" className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b2a24]/90 via-[#0f3d34]/55 to-[#1f6b5c]/35" />
        <BedGrid
          className="absolute inset-0 [mask-image:linear-gradient(to_top,black_35%,transparent_85%)] text-white/[0.12]"
          tintA="fill-[#9fe0cf]/45"
          tintB="fill-[#9fe0cf]/80"
        />
        <p className="absolute right-12 bottom-12 left-12 max-w-[22ch] font-heading text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-white xl:text-5xl">
          Every bed, every resident, in one place.
        </p>
      </div>
    </div>
  );
}
