"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { Result } from "@/server/errors";

/** "Cancel" on a scheduled announcement, with a confirm dialog (nothing is sent after it). */
export function CancelScheduled({
  orgSlug,
  scheduledAnnouncementId,
  title,
  cancel,
}: {
  orgSlug: string;
  scheduledAnnouncementId: string;
  title: string;
  cancel: (input: Record<string, unknown>) => Promise<Result<{ cancelled: boolean }>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Cancel<span className="sr-only"> {title}</span>
      </Button>
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent>
          <DialogTitle>Cancel this scheduled announcement?</DialogTitle>
          <DialogDescription>
            Nothing will be sent. You can schedule a new one at any time.
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Keep it
              </Button>
            </DialogClose>
            <Button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const result = await cancel({ orgSlug, scheduledAnnouncementId });
                  setOpen(false);
                  if (result.ok) toast({ title: "Scheduled announcement cancelled." });
                  else toast({ title: result.error.message, variant: "error" });
                  router.refresh();
                })
              }
            >
              {pending ? "Cancelling…" : "Cancel announcement"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
