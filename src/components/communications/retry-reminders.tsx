"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { Result } from "@/server/errors";

/**
 * "Retry failed reminder emails" (spec F13.2): re-queues the failed ones (the dispatch job sends
 * them) and says how many in a live region. With no `invoiceId` it covers the organisation.
 */
export function RetryReminders({
  orgSlug,
  invoiceId,
  retryable,
  label,
  retry,
}: {
  orgSlug: string;
  invoiceId?: string;
  /** Failed emails a retry would re-queue. */
  retryable: number;
  label: string;
  retry: (input: Record<string, unknown>) => Promise<Result<{ requeued: number }>>;
}) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={pending || retryable === 0}
          onClick={() =>
            start(async () => {
              const result = await retry({ orgSlug, ...(invoiceId ? { invoiceId } : {}) });
              if (result.ok) {
                setFailed(false);
                setMessage(
                  result.data.requeued === 0
                    ? "Nothing to retry."
                    : `${result.data.requeued} reminder emails queued to retry.`,
                );
                router.refresh();
              } else {
                setFailed(true);
                setMessage(result.error.message);
              }
            })
          }
        >
          {pending ? "Retrying…" : label}
        </Button>
      </div>
      <p
        aria-live="polite"
        role={failed ? "alert" : undefined}
        className={failed ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
      >
        {message}
      </p>
    </div>
  );
}
