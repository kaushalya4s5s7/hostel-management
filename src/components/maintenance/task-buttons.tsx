"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * The buttons of a task row: "Mark done" for the assignee (and triage roles) and "Cancel" for
 * triage roles. Errors show next to the buttons; the buttons are disabled while one is pending.
 */
export function TaskButtons({
  orgSlug,
  taskId,
  canDone,
  canCancel,
  update,
}: {
  orgSlug: string;
  taskId: string;
  canDone: boolean;
  canCancel: boolean;
  update: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(action: "done" | "cancel") {
    if (pending) return;
    startTransition(async () => {
      const result = await update({ orgSlug, taskId, action });
      if (result.ok) {
        setError(null);
        toast({ title: action === "done" ? "Task done." : "Task cancelled." });
        router.refresh();
        return;
      }
      setError(result.error.message);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canDone ? (
        <Button type="button" size="sm" disabled={pending} onClick={() => run("done")}>
          Mark done
        </Button>
      ) : null}
      {canCancel ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => run("cancel")}
        >
          Cancel task
        </Button>
      ) : null}
      {error ? (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
