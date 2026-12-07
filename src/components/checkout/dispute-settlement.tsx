"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { FIELD_CLASS } from "@/components/inventory/form-kit";

/** "Dispute" (F10.2, D15): the resident says what is wrong while the settlement waits. */
export function DisputeSettlement({
  settlementId,
  submit,
}: {
  settlementId: string;
  submit: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const id = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ settlementId, reason });
      if (result.ok) {
        toast({ title: "Your dispute was sent to the office." });
        router.refresh();
        return;
      }
      setError(result.error.fieldErrors?.reason?.[0] ?? result.error.message);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <Label htmlFor={id}>Tell the office what is wrong</Label>
      <textarea
        id={id}
        value={reason}
        maxLength={1000}
        rows={3}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setReason(event.target.value)}
        className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="outline" disabled={pending} aria-disabled={pending}>
          {pending ? "Sending…" : "Dispute"}
        </Button>
      </div>
    </form>
  );
}
