"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { shortfallWarning } from "@/lib/checkout";
import { formatDay } from "@/lib/stays";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FIELD_CLASS,
  FormAlert,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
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

type Submit<T = unknown> = (input: Record<string, unknown>) => Promise<Result<T>>;

function ReasonField({
  id,
  label,
  value,
  onChange,
  error,
  required,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  required?: boolean;
  hint?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        name="reason"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={500}
        rows={3}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") ||
          undefined
        }
        className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Staff record a notice on the resident's behalf (F10.1): the reason is required, the intended
 * date optional. One idempotency key per opening of the dialog, so a double click gives one
 * notice.
 */
export function RecordNotice({
  orgSlug,
  stayId,
  today,
  computedIfToday,
  submit,
}: {
  orgSlug: string;
  stayId: string;
  today: string;
  computedIfToday: string;
  submit: Submit;
}) {
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [intended, setIntended] = useState("");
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
        reason,
        ...(intended ? { intendedExitDate: intended } : {}),
        idempotencyKey: key,
      });
      if (result.ok) {
        setOpen(false);
        setReason("");
        setIntended("");
        setKey(crypto.randomUUID());
        toast({ title: "Notice recorded." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setErrors({});
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          Record notice
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Record notice for the resident</DialogTitle>
        <DialogDescription>
          Their exit date is the notice period from today: {formatDay(computedIfToday)}. The notice
          is saved as it is now and can&apos;t be edited, only withdrawn.
        </DialogDescription>
        <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors._form ?? errors.stayId ?? errors.idempotencyKey} />
          <ReasonField
            id={`${id}-reason`}
            label="Reason for recording it on their behalf"
            value={reason}
            onChange={setReason}
            error={errors.reason}
            required
          />
          <TextField
            label="Date they plan to leave (optional)"
            type="date"
            name="intendedExitDate"
            min={today}
            value={intended}
            onChange={(event) => setIntended(event.target.value)}
            error={errors.intendedExitDate}
            hint={shortfallWarning(formatDay(computedIfToday))}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Not now
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Saving…" : "Record notice"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Withdraw an active notice with a reason (staff on the resident page, a resident in the portal). */
export function WithdrawNotice({
  orgSlug,
  noticeId,
  submit,
  className,
}: {
  /** Staff pass the organisation slug; the portal's action resolves it from the session. */
  orgSlug?: string;
  noticeId: string;
  submit: Submit;
  className?: string;
}) {
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ ...(orgSlug ? { orgSlug } : {}), noticeId, reason });
      if (result.ok) {
        setOpen(false);
        setReason("");
        toast({ title: "Notice withdrawn." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setErrors({});
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className={className}>
          Withdraw notice
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Withdraw this notice?</DialogTitle>
        <DialogDescription>
          The notice stays on record as it was given. To leave later, a new notice is needed, with a
          new date.
        </DialogDescription>
        <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors._form ?? errors.noticeId} />
          <ReasonField
            id={`${id}-reason`}
            label="Reason"
            value={reason}
            onChange={setReason}
            error={errors.reason}
            required
          />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Keep the notice
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Withdrawing…" : "Withdraw notice"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The portal's "Give notice" form: an optional intended date and reason, one idempotency key. */
export function GiveNoticeForm({
  today,
  computedIfToday,
  noticeDays,
  submit,
}: {
  today: string;
  computedIfToday: string;
  noticeDays: number;
  submit: Submit;
}) {
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [intended, setIntended] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        ...(intended ? { intendedExitDate: intended } : {}),
        ...(reason ? { reason } : {}),
        idempotencyKey: key,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: "Your notice was sent." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormAlert message={errors._form ?? errors.idempotencyKey} />
      <p className="text-sm text-muted-foreground">
        This property asks for {noticeDays} days&apos; notice. If you give notice today, your exit
        date is <strong className="text-foreground">{formatDay(computedIfToday)}</strong>.
      </p>
      <TextField
        label="The date you plan to leave (optional)"
        type="date"
        name="intendedExitDate"
        min={today}
        value={intended}
        onChange={(event) => setIntended(event.target.value)}
        error={errors.intendedExitDate}
        hint={shortfallWarning(formatDay(computedIfToday))}
      />
      <ReasonField
        id={`${id}-reason`}
        label="Reason (optional)"
        value={reason}
        onChange={setReason}
        error={errors.reason}
      />
      <Button type="submit" disabled={pending} aria-disabled={pending} className="min-h-11">
        {pending ? "Sending…" : "Give notice"}
      </Button>
    </form>
  );
}
