"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { FormAlert } from "@/components/inventory/form-kit";
import { focusWhenReady } from "@/lib/focus";

/**
 * "Check in" on an expected arrival (F6.1): the rules acknowledgement (required; shows when the
 * resident accepted them during onboarding), whether keys were handed over, and the arrival
 * date, which only a role with `stay.backdate` sees (today otherwise). Warns when the ID isn't
 * verified yet; the operator decides. The submit carries one idempotency key.
 */
export function CheckIn({
  orgSlug,
  stayId,
  today,
  canBackdate,
  idVerified,
  rulesAcceptedOn,
  submit,
}: {
  orgSlug: string;
  stayId: string;
  today: string;
  canBackdate: boolean;
  idVerified: boolean;
  /** Already formatted, or null when the resident hasn't accepted the rules online. */
  rulesAcceptedOn: string | null;
  submit: (input: Record<string, unknown>) => Promise<Result<{ stayId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [arrival, setArrival] = useState(today);
  const [rulesAck, setRulesAck] = useState(false);
  const [keys, setKeys] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        stayId,
        ...(canBackdate ? { arrivalDate: arrival } : {}),
        rulesAck,
        keysIssued: keys,
        idempotencyKey: key,
      });
      if (result.ok) {
        setOpen(false);
        setKey(crypto.randomUUID());
        toast({ title: "Checked in. The bed is now occupied." });
        router.refresh();
        return;
      }
      const fields = result.error.fieldErrors ?? {};
      const next: Record<string, string> = {};
      for (const [name, list] of Object.entries(fields)) if (list[0]) next[name] = list[0];
      if (Object.keys(next).length === 0) next.form = result.error.message;
      setErrors(next);
      focusWhenReady(() =>
        document
          .getElementById(`${id}-form`)
          ?.querySelector<HTMLElement>("[aria-invalid='true'], [role='alert']"),
      );
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setArrival(today);
          setRulesAck(false);
          setKeys(false);
          setErrors({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button">Check in</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Check in</DialogTitle>
        <DialogDescription>
          Confirm the resident has arrived. The bed becomes occupied and billing starts on the
          arrival date.
        </DialogDescription>
        <form id={`${id}-form`} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors.form ?? errors.stayId ?? errors.idempotencyKey} />
          {idVerified ? null : (
            <p role="status" className="rounded-lg border bg-muted p-3 text-sm">
              This resident&apos;s ID isn&apos;t verified yet. You can still check them in.
            </p>
          )}
          {canBackdate ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-arrival`}>Arrival date</Label>
              <Input
                id={`${id}-arrival`}
                type="date"
                value={arrival}
                max={today}
                onChange={(e) => setArrival(e.target.value)}
                aria-invalid={errors.arrivalDate ? true : undefined}
              />
              {errors.arrivalDate ? (
                <p className="text-sm text-destructive">{errors.arrivalDate}</p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={rulesAck}
                onChange={(e) => setRulesAck(e.target.checked)}
                aria-invalid={errors.rulesAck ? true : undefined}
                className="size-5"
              />
              The resident acknowledged the house rules
            </label>
            {rulesAcceptedOn ? (
              <p className="text-sm text-muted-foreground">
                They accepted the rules online on {rulesAcceptedOn}.
              </p>
            ) : null}
            {errors.rulesAck ? <p className="text-sm text-destructive">{errors.rulesAck}</p> : null}
          </div>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={keys}
              onChange={(e) => setKeys(e.target.checked)}
              className="size-5"
            />
            Keys issued
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Not yet
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Checking in…" : "Confirm check-in"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
