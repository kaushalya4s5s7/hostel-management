"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { TicketStatus } from "@/lib/maintenance";
import type { Result } from "@/server/errors";
import { FIELD_CLASS, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

type Run = (input: Record<string, unknown>) => Promise<Result<unknown>>;

/**
 * What a resident can do with their complaint: confirm a resolution (closing it) or reopen a
 * resolved or closed one with a reason. Each sends the status the screen showed, so a stale
 * screen is refused with "This ticket changed meanwhile".
 */
export function ComplaintActions({
  ticketId,
  status,
  can,
  confirm,
  reopen,
}: {
  ticketId: string;
  status: TicketStatus;
  can: { confirm: boolean; reopen: boolean };
  confirm: Run;
  reopen: Run;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!can.confirm && !can.reopen) return null;

  function run(call: Run, input: Record<string, unknown>, done: string, event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await call({ ticketId, fromStatus: status, ...input });
      if (result.ok) {
        setErrors({});
        toast({ title: done });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <section
      aria-labelledby="your-reply"
      className="mt-8 flex flex-col gap-5 rounded-lg border bg-card p-5"
    >
      <h2 id="your-reply" className="font-semibold">
        {status === "resolved" ? "Is it fixed?" : "Not fixed after all?"}
      </h2>
      {errors._form ? (
        <p role="alert" className="text-sm text-destructive">
          {errors._form}
        </p>
      ) : null}
      {can.confirm ? (
        <div>
          <Button
            type="button"
            className="min-h-11"
            disabled={pending}
            onClick={() => run(confirm, {}, "Thank you. The complaint is closed.")}
          >
            Yes, it is fixed
          </Button>
        </div>
      ) : null}
      {can.reopen ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => run(reopen, { reason }, "Complaint reopened.", event)}
        >
          <Label htmlFor="reopen-reason">What is still wrong?</Label>
          <textarea
            id="reopen-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            maxLength={1000}
            aria-invalid={errors.reason ? true : undefined}
            className={`${FIELD_CLASS} h-auto py-2`}
          />
          {errors.reason ? <p className="text-sm text-destructive">{errors.reason}</p> : null}
          <div>
            <Button type="submit" variant="secondary" className="min-h-11" disabled={pending}>
              Reopen complaint
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
