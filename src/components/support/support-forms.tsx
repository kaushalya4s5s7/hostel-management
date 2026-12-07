"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { FIELD_CLASS, FormAlert } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import type { Result } from "@/server/errors";

type Submit = (input: unknown) => Promise<Result<unknown>>;

/** Runs `submit`, shows the first problem under the form, and refreshes on success. */
function useSubmit(submit: Submit, onDone: (data: unknown) => void) {
  const [message, setMessage] = useState<string | undefined>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  function run(input: unknown, success: string) {
    if (pending) return;
    startTransition(async () => {
      const result = await submit(input);
      if (result.ok) {
        setMessage(undefined);
        setFields({});
        toast({ title: success });
        onDone(result.data);
        return;
      }
      const next: Record<string, string> = {};
      for (const [key, list] of Object.entries(result.error.fieldErrors ?? {})) {
        if (list[0]) next[key] = list[0];
      }
      setFields(next);
      setMessage(Object.keys(next).length === 0 ? result.error.message : undefined);
    });
  }
  return { run, message, fields, pending };
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return text ? (
    <p id={id} className="text-sm text-destructive">
      {text}
    </p>
  ) : null;
}

/** "Open a case": subject and first message. */
export function NewCaseForm({ orgSlug, submit }: { orgSlug: string; submit: Submit }) {
  const router = useRouter();
  const id = useId();
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const state = useSubmit(submit, (data) => {
    setSubject("");
    setMessage("");
    router.push(`/o/${orgSlug}/support/${(data as { caseId: string }).caseId}`);
    router.refresh();
  });
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    state.run({ orgSlug, subject, message }, "Your case is open.");
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormAlert message={state.message} />
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-subject`}>Subject</Label>
        <input
          id={`${id}-subject`}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={150}
          aria-invalid={state.fields.subject ? true : undefined}
          aria-describedby={`${id}-subject-error`}
          className={FIELD_CLASS}
        />
        <FieldError id={`${id}-subject-error`} text={state.fields.subject} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-message`}>How can we help?</Label>
        <textarea
          id={`${id}-message`}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={5000}
          rows={6}
          aria-invalid={state.fields.message ? true : undefined}
          aria-describedby={`${id}-message-error`}
          className={`min-h-32 py-2 ${FIELD_CLASS} h-auto`}
        />
        <FieldError id={`${id}-message-error`} text={state.fields.message} />
      </div>
      <Button
        type="submit"
        disabled={state.pending}
        aria-disabled={state.pending}
        className="self-start"
      >
        {state.pending ? "Sending…" : "Open case"}
      </Button>
    </form>
  );
}

/** A reply box, for either side: `extra` carries the ids the action needs. */
export function ReplyForm({ extra, submit }: { extra: Record<string, string>; submit: Submit }) {
  const router = useRouter();
  const id = useId();
  const [body, setBody] = useState("");
  const state = useSubmit(submit, () => {
    setBody("");
    router.refresh();
  });
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    state.run({ ...extra, body }, "Message sent.");
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-3">
      <FormAlert message={state.message} />
      <Label htmlFor={`${id}-body`}>Reply</Label>
      <textarea
        id={`${id}-body`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={5000}
        rows={4}
        aria-invalid={state.fields.body ? true : undefined}
        aria-describedby={`${id}-body-error`}
        className={`min-h-24 py-2 ${FIELD_CLASS} h-auto`}
      />
      <FieldError id={`${id}-body-error`} text={state.fields.body} />
      <Button
        type="submit"
        disabled={state.pending}
        aria-disabled={state.pending}
        className="self-start"
      >
        {state.pending ? "Sending…" : "Send reply"}
      </Button>
    </form>
  );
}

/** The platform team's status control for a case. */
export function CaseStatusForm({
  orgId,
  caseId,
  status,
  submit,
}: {
  orgId: string;
  caseId: string;
  status: string;
  submit: Submit;
}) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(status);
  const state = useSubmit(submit, () => router.refresh());
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        state.run({ orgId, caseId, status: value }, "Status updated.");
      }}
      className="flex flex-wrap items-end gap-3"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-status`}>Status</Label>
        <select
          id={`${id}-status`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className={FIELD_CLASS}
        >
          <option value="open">Open</option>
          <option value="waiting_on_customer">Waiting on customer</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>
      <Button
        type="submit"
        variant="outline"
        disabled={state.pending}
        aria-disabled={state.pending}
      >
        Set status
      </Button>
      <FormAlert message={state.message} />
    </form>
  );
}

/** The owner's form to grant support access. */
export function GrantAccessForm({
  orgSlug,
  maxHours,
  submit,
}: {
  orgSlug: string;
  maxHours: number;
  submit: Submit;
}) {
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState("");
  const [hours, setHours] = useState("24");
  const [reason, setReason] = useState("");
  const state = useSubmit(submit, () => {
    setEmail("");
    setReason("");
    router.refresh();
  });
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    state.run(
      { orgSlug, email, hours: hours.trim() === "" ? null : Number(hours), reason },
      "Support access granted.",
    );
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormAlert message={state.message} />
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-email`}>Operator email</Label>
        <input
          id={`${id}-email`}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={state.fields.email ? true : undefined}
          aria-describedby={`${id}-email-error`}
          className={FIELD_CLASS}
        />
        <FieldError id={`${id}-email-error`} text={state.fields.email} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-hours`}>Hours (1 to {maxHours})</Label>
        <input
          id={`${id}-hours`}
          type="number"
          min={1}
          max={maxHours}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          aria-invalid={state.fields.hours ? true : undefined}
          aria-describedby={`${id}-hours-error`}
          className={FIELD_CLASS}
        />
        <FieldError id={`${id}-hours-error`} text={state.fields.hours} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-reason`}>Reason</Label>
        <input
          id={`${id}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          aria-invalid={state.fields.reason ? true : undefined}
          aria-describedby={`${id}-reason-error`}
          className={FIELD_CLASS}
        />
        <FieldError id={`${id}-reason-error`} text={state.fields.reason} />
      </div>
      <Button
        type="submit"
        disabled={state.pending}
        aria-disabled={state.pending}
        className="self-start"
      >
        {state.pending ? "Granting…" : "Grant read-only access"}
      </Button>
    </form>
  );
}

/** Revokes one grant. */
export function RevokeAccessButton({
  orgSlug,
  grantId,
  label,
  submit,
}: {
  orgSlug: string;
  grantId: string;
  label: string;
  submit: Submit;
}) {
  const router = useRouter();
  const state = useSubmit(submit, () => router.refresh());
  return (
    <>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={state.pending}
        aria-disabled={state.pending}
        onClick={() => state.run({ orgSlug, grantId }, "Support access revoked.")}
      >
        Revoke<span className="sr-only"> access of {label}</span>
      </Button>
      <FormAlert message={state.message} />
    </>
  );
}
