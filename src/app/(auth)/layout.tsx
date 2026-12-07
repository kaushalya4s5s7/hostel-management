import Link from "next/link";
import { ThemeSwitch } from "@/components/theme/theme-switch";

/**
 * Account pages: public ones (sign-up, verification, sign-in, password reset) and, until the
 * app shell exists (ticket 05), the signed-in account security page.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-2 sm:px-6">
          <Link href="/" className="font-heading text-lg font-semibold tracking-tight">
            Hostel Management
          </Link>
          <ThemeSwitch />
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-md flex-1 px-4 py-10 outline-none sm:px-6 sm:py-16"
      >
        {children}
      </main>
    </>
  );
}
