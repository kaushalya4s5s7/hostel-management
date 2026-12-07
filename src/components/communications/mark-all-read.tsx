"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/** "Mark all as read" for the inbox it is shown on (the organisation comes from the action). */
export function MarkAllRead({
  orgSlug,
  submit,
}: {
  /** Staff actions name the organisation; the portal's come from the resident's membership. */
  orgSlug?: string;
  submit: (input: Record<string, unknown>) => Promise<Result<{ marked: number }>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="secondary"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await submit({ ...(orgSlug ? { orgSlug } : {}), all: true });
          if (result.ok) {
            toast({ title: "Marked all as read." });
            router.refresh();
          } else toast({ title: result.error.message, variant: "error" });
        })
      }
    >
      {pending ? "Marking…" : "Mark all as read"}
    </Button>
  );
}
