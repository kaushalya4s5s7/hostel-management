"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { Result } from "@/server/errors";

/**
 * Keeps Your exports fresh while any export is queued or running: every few seconds it calls the
 * kick action (which runs pending jobs) and refreshes the page. Renders nothing; the page's own
 * status text is the polite live region.
 */
export function ExportsPoller({
  orgSlug,
  working,
  kick,
}: {
  orgSlug: string;
  working: boolean;
  kick: (input: Record<string, unknown>) => Promise<Result<{ working: number }>>;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      void kick({ orgSlug }).then(() => router.refresh());
    }, 3000);
    return () => clearInterval(timer);
  }, [working, orgSlug, kick, router]);
  return null;
}
