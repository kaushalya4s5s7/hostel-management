"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { CorrectionOutcome } from "@/server/billing";
import type { Result } from "@/server/errors";
import { FIELD_CLASS, FormAlert, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

/**
 * Approve or reject one pending correction. Approving can carry a note; rejecting needs a
 * reason. The requester's own correction can't be approved (the server says so); the button is
 * still shown so the reason is never a mystery.
 */
export function CorrectionDecision({
  orgSlug,
  correctionId,
  summary,
  approve,
  reject,
}: {
  orgSlug: string;
  correctionId: string;
  summary: string;
  approve: (input: Record<string, unknown>) => Promise<Result<CorrectionOutcome>>;
  reject: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function close() {
    setMode(null);
    setText("");
    setErrors({});
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || mode === null) return;
    startTransition(async () => {
      const result =
        mode === "approve"
          ? await approve({ orgSlug, correctionId, ...(text ? { note: text } : {}) })
          : await reject({ orgSlug, correctionId, reason: text });
      if (result.ok) {
        toast({ title: mode === "approve" ? "Approved." : "Rejected." });
        close();
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <div className="flex gap-2">
      {(["approve", "reject"] as const).map((which) => (
        <Dialog
          key={which}
          open={mode === which}
          onOpenChange={(open) => (open ? setMode(which) : close())}
        >
          <DialogTrigger asChild>
            <Button size="sm" variant={which === "approve" ? "default" : "secondary"}>
              {which === "approve" ? "Approve" : "Reject"}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>{which === "approve" ? "Approve" : "Reject"} this correction?</DialogTitle>
            <DialogDescription>{summary}</DialogDescription>
            <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
              <FormAlert message={errors._form} />
              <div className="flex flex-col gap-2">
                <Label htmlFor={`note-${which}`}>
                  {which === "approve" ? "Note (optional)" : "Reason"}
                </Label>
                <textarea
                  id={`note-${which}`}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  rows={3}
                  maxLength={500}
                  aria-invalid={errors.reason || errors.note ? true : undefined}
                  className={`${FIELD_CLASS} h-auto py-2`}
                />
                {errors.reason || errors.note ? (
                  <p className="text-sm text-destructive">{errors.reason ?? errors.note}</p>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button type="button" variant="secondary">
                    Cancel
                  </Button>
                </DialogClose>
                <Button
                  type="submit"
                  disabled={pending}
                  variant={which === "approve" ? "default" : "destructive"}
                >
                  {pending ? "Saving…" : which === "approve" ? "Approve" : "Reject"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ))}
    </div>
  );
}
