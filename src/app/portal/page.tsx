import type { Metadata } from "next";
import { House } from "lucide-react";
import { getPortalCtx } from "@/server/identity";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Home" };
}

/**
 * The resident portal's home. A placeholder until resident onboarding (feature 3) gives the
 * resident a stay: then their room, dues and requests appear here.
 */
export default async function PortalHomePage() {
  const ctx = await getPortalCtx();
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Home</h1>
      <div className="mt-6 flex gap-4 rounded-lg border border-dashed bg-card p-5">
        <House aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
        <div>
          <p className="font-medium">Your hostel will appear here.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Once {ctx.orgName} adds you to a bed, you will see your room, your dues and your
            requests on this page.
          </p>
        </div>
      </div>
    </>
  );
}
