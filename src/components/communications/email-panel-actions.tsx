"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { SendResult } from "@/server/communications";
import type { Result } from "@/server/errors";

/**
 * "Send queued emails" and "Retry failed emails" (spec F13.2). Sending is driven from this page
 * (KD90): it calls the send action again and again while emails remain, showing progress in a
 * live region, and stops on an error, when nothing moved, or when the user leaves the page. The
 * rest stay queued and the button resumes. Right after publishing the page starts by itself
 * (`autoStart`).
 */
export function EmailPanelActions({
  orgSlug,
  announcementId,
  waiting,
  retryable,
  autoStart,
  send,
  retry,
}: {
  orgSlug: string;
  announcementId: string;
  /** Emails still queued (or whose send is stuck). */
  waiting: number;
  /** Failed emails a retry would re-queue. */
  retryable: number;
  autoStart: boolean;
  send: (input: Record<string, unknown>) => Promise<Result<SendResult>>;
  retry: (input: Record<string, unknown>) => Promise<Result<{ requeued: number }>>;
}) {
  const router = useRouter();
  const [progress, setProgress] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, startRetry] = useTransition();
  const stopped = useRef(false);
  const started = useRef(false);

  async function drain() {
    setRunning(true);
    setError(null);
    let done = 0;
    while (!stopped.current) {
      const result = await send({ orgSlug, announcementId });
      if (!result.ok) {
        setError(result.error.message);
        break;
      }
      const { sent, failed, skipped, remaining } = result.data;
      const moved = sent + failed + skipped;
      done += moved;
      setProgress(`Sending emails: ${done} of ${done + remaining}`);
      if (remaining === 0) {
        setProgress("All emails processed.");
        break;
      }
      if (moved === 0) {
        setError("Another request is sending these emails. Try again in a minute.");
        break;
      }
    }
    setRunning(false);
    router.refresh();
  }

  useEffect(() => {
    stopped.current = false;
    if (autoStart && waiting > 0 && !started.current) {
      started.current = true;
      void drain();
    }
    return () => {
      stopped.current = true;
    };
    // The loop is started once, for the page that opened with ?send=1.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={running || waiting === 0}
          onClick={() => {
            stopped.current = false;
            void drain();
          }}
        >
          {running ? "Sending…" : "Send queued emails"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={retrying || running || retryable === 0}
          onClick={() =>
            startRetry(async () => {
              const result = await retry({ orgSlug, announcementId });
              if (result.ok) {
                toast({ title: `${result.data.requeued} emails queued to retry.` });
                router.refresh();
              } else toast({ title: result.error.message, variant: "error" });
            })
          }
        >
          {retrying ? "Retrying…" : "Retry failed emails"}
        </Button>
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {progress}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
