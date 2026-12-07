"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { FIELD_CLASS, FormAlert } from "@/components/inventory/form-kit";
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
import type { Result } from "@/server/errors";

type Submit = (input: unknown) => Promise<Result<unknown>>;

/** Focus the page's main region after the panel it was in has been replaced. */
function focusMain() {
  requestAnimationFrame(() => document.getElementById("main-content")?.focus());
}

/**
 * "Close organisation" (F17.2): what happens, then a dialog that asks for the slug, an optional
 * reason and an acknowledgement. The submit stays disabled until the slug matches and the box
 * is ticked. Destructive styling, with the consequence in words (never colour alone).
 */
export function ClosurePanel({
  orgSlug,
  orgName,
  retentionDays,
  submit,
}: {
  orgSlug: string;
  orgName: string;
  retentionDays: number;
  submit: Submit;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const [fieldMessage, setFieldMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const ready = slug === orgSlug && acknowledged;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending || !ready) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        confirmSlug: slug,
        ...(reason.trim() ? { reason } : {}),
      });
      if (result.ok) {
        setOpen(false);
        toast({ title: "Organisation closed." });
        router.refresh();
        focusMain();
        return;
      }
      setFieldMessage(result.error.fieldErrors?.confirmSlug?.[0]);
      setMessage(result.error.fieldErrors?.confirmSlug ? undefined : result.error.message);
    });
  }

  return (
    <section
      aria-labelledby="close-heading"
      className="rounded-panel border border-destructive/40 bg-card p-5"
    >
      <h2 id="close-heading" className="font-heading text-xl font-semibold">
        Close organisation
      </h2>
      <ul className="mt-2 max-w-[60ch] list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Your staff lose access straight away. Their roles come back if you reopen.</li>
        <li>Residents keep read access to their own records. Nothing can be changed.</li>
        <li>
          Pending invitations and support access are ended. They are not restored by reopening.
        </li>
        <li>Your data is deleted {retentionDays} days after closing. You can reopen until then.</li>
      </ul>
      <p className="mt-3 max-w-[60ch] text-sm">
        Export your data first: nothing can be recovered after it is deleted.
      </p>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setSlug("");
            setReason("");
            setAcknowledged(false);
            setMessage(undefined);
            setFieldMessage(undefined);
          }
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="destructive" className="mt-4">
            Close organisation…
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Close {orgName}?</DialogTitle>
          <DialogDescription>
            Staff lose access, and the data is deleted {retentionDays} days from now unless you
            reopen.
          </DialogDescription>
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
            <FormAlert message={message} />
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-slug`}>
                Type <span className="font-mono">{orgSlug}</span> to confirm
              </Label>
              <input
                id={`${id}-slug`}
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={fieldMessage ? true : undefined}
                aria-describedby={fieldMessage ? `${id}-slug-error` : undefined}
                className={FIELD_CLASS}
              />
              {fieldMessage ? (
                <p id={`${id}-slug-error`} className="text-sm text-destructive">
                  {fieldMessage}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-reason`}>Why are you closing it? (optional)</Label>
              <textarea
                id={`${id}-reason`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                rows={3}
                className={`min-h-20 py-2 ${FIELD_CLASS} h-auto`}
              />
            </div>
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                className="mt-1 size-5"
              />
              <span>
                I understand that staff lose access and that the data is deleted for good after{" "}
                {retentionDays} days.
              </span>
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button
                type="submit"
                variant="destructive"
                disabled={!ready || pending}
                aria-disabled={!ready || pending}
              >
                {pending ? "Closing…" : "Close organisation"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** What an owner sees on a closed organisation: the dates and "Reopen organisation". */
export function ReopenPanel({
  orgSlug,
  closedOn,
  purgeOn,
  submit,
}: {
  orgSlug: string;
  closedOn: string;
  purgeOn: string;
  submit: Submit;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  function reopen() {
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ orgSlug });
      if (result.ok) {
        setMessage(undefined);
        toast({ title: "Organisation reopened." });
        router.refresh();
        focusMain();
        return;
      }
      setMessage(result.error.message);
    });
  }
  return (
    <section aria-labelledby="reopen-heading" className="rounded-panel border bg-card p-5">
      <h2 id="reopen-heading" className="font-heading text-xl font-semibold">
        This organisation is closed
      </h2>
      <p className="mt-1 max-w-[60ch] text-sm text-muted-foreground">
        Closed on {closedOn}. Its data will be deleted on {purgeOn}. Until then you can reopen it:
        staff roles come back, but support access and invitations that were ended stay ended.
      </p>
      <div className="mt-4 flex flex-col gap-3">
        <FormAlert message={message} />
        <Button
          type="button"
          onClick={reopen}
          disabled={pending}
          aria-disabled={pending}
          className="self-start"
        >
          {pending ? "Reopening…" : "Reopen organisation"}
        </Button>
      </div>
    </section>
  );
}
