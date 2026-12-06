import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPageMember } from "@/server/identity";

export async function generateMetadata(): Promise<Metadata> {
  const { memberships } = await getPageMember();
  if (!memberships.some((m) => m.role === "resident")) notFound();
  return { title: "Home" };
}

/**
 * The resident portal's home. Minimal until the portal shell (ticket 05) and resident
 * onboarding (feature 3): only a signed-in resident gets here; anyone else gets a 404.
 */
export default async function PortalPage() {
  const { memberships } = await getPageMember();
  if (!memberships.some((m) => m.role === "resident")) notFound();
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-xl flex-1 px-4 py-10 outline-none sm:px-6"
    >
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Home</h1>
      <p className="mt-2 text-muted-foreground">Your hostel will appear here.</p>
    </main>
  );
}
