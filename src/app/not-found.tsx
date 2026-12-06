import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found" };

/**
 * Replaces Next.js's default 404, whose inline <style> the CSP blocks (AC15). Rendered inside
 * the root layout, so it has the skip link and theme.
 */
export default function NotFound() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-4 py-16 outline-none sm:px-6"
    >
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-3 text-muted-foreground">
        The address may be mistyped, or the page may have moved.
      </p>
      <Button asChild className="mt-8 self-start">
        <Link href="/">Go to the home page</Link>
      </Button>
    </main>
  );
}
