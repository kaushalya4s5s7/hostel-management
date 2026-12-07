"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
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
import { FIELD_CLASS } from "@/components/inventory/form-kit";

type Submit = (input: unknown) => Promise<Result<unknown>>;

interface Props {
  orgId: string;
  orgName: string;
  currentPlanCode: string;
  plans: readonly { code: string; name: string }[];
  changePlan: Submit;
  extendTrial: Submit;
  recordRenewal: Submit;
  setStatus: Submit;
  /** Subscriptions part 2: shown only when the organisation is closed and its window has ended. */
  purge?: { slug: string; submit: Submit };
}

/** One small form of the console: its own submit, message and focus handling. */
function MiniForm({
  title,
  submitLabel,
  build,
  done,
  children,
}: {
  title: string;
  submitLabel: string;
  build: (data: FormData) => unknown;
  done: Submit;
  children: ReactNode;
}) {
  const router = useRouter();
  const id = useId();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await done(build(data));
      if (result.ok) {
        setMessage(null);
        toast({ title: `${title}: done.` });
        router.refresh();
        return;
      }
      const field = Object.values(result.error.fieldErrors ?? {})[0]?.[0];
      setMessage(field ?? result.error.message);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby={`${id}-title`} className="border-t pt-4">
      <h3 id={`${id}-title`} className="font-heading text-base font-semibold">
        {title}
      </h3>
      <div className="mt-2 flex flex-wrap items-end gap-3">{children}</div>
      {message ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {message}
        </p>
      ) : null}
      <Button type="submit" className="mt-3" disabled={pending} aria-disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex min-w-40 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

/**
 * The platform actions on one organisation (F17.1: change plan, extend trial, record renewal,
 * set status), in a dialog. Each form calls its own action; the service decides and audits.
 */
export function OrgActions({
  orgId,
  orgName,
  currentPlanCode,
  plans,
  changePlan,
  extendTrial,
  recordRenewal,
  setStatus,
  purge,
}: Props) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Manage<span className="sr-only"> {orgName}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{orgName}</DialogTitle>
        <DialogDescription>
          Every change is recorded in this organisation&apos;s activity log.
        </DialogDescription>
        <div className="flex max-h-[70dvh] flex-col gap-4 overflow-y-auto">
          <MiniForm
            title="Change plan"
            submitLabel="Change plan"
            done={changePlan}
            build={(data) => ({ orgId, planCode: data.get("planCode") })}
          >
            <Field label="Plan">
              {(id) => (
                <select
                  id={id}
                  name="planCode"
                  defaultValue={currentPlanCode}
                  className={FIELD_CLASS}
                >
                  {plans.map((plan) => (
                    <option key={plan.code} value={plan.code}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </MiniForm>
          <MiniForm
            title="Extend trial"
            submitLabel="Extend trial"
            done={extendTrial}
            build={(data) => ({ orgId, days: Number(data.get("days")) })}
          >
            <Field label="Days (1 to 30)">
              {(id) => (
                <input
                  id={id}
                  name="days"
                  type="number"
                  min={1}
                  max={30}
                  defaultValue={7}
                  className={FIELD_CLASS}
                />
              )}
            </Field>
          </MiniForm>
          <MiniForm
            title="Record renewal"
            submitLabel="Record renewal"
            done={recordRenewal}
            build={(data) => ({ orgId, periodEnd: data.get("periodEnd") })}
          >
            <Field label="Paid until">
              {(id) => <input id={id} name="periodEnd" type="date" className={FIELD_CLASS} />}
            </Field>
          </MiniForm>
          <MiniForm
            title="Set status"
            submitLabel="Set status"
            done={setStatus}
            build={(data) => ({ orgId, status: data.get("status"), reason: data.get("reason") })}
          >
            <Field label="Status">
              {(id) => (
                <select id={id} name="status" defaultValue="read_only" className={FIELD_CLASS}>
                  <option value="trialing">Trial</option>
                  <option value="active">Active</option>
                  <option value="read_only">Read-only</option>
                </select>
              )}
            </Field>
            <Field label="Reason">
              {(id) => <input id={id} name="reason" maxLength={500} className={FIELD_CLASS} />}
            </Field>
          </MiniForm>
          {purge ? (
            <MiniForm
              title="Delete data"
              submitLabel="Delete data"
              done={purge.submit}
              build={(data) => ({ orgId, confirmSlug: data.get("confirmSlug") })}
            >
              <p className="basis-full text-sm text-muted-foreground">
                The retention window has ended. This deletes the organisation&apos;s files and
                anonymises its personal data. It cannot be undone.
              </p>
              <Field label={`Type ${purge.slug} to confirm`}>
                {(id) => (
                  <input
                    id={id}
                    name="confirmSlug"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className={FIELD_CLASS}
                  />
                )}
              </Field>
            </MiniForm>
          ) : null}
        </div>
        <div className="flex justify-end">
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Close
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
