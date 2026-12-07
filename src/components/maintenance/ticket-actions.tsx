"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import {
  CLOSE_REASONS,
  CLOSE_REASON_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  type TicketPriority,
  type TicketStatus,
} from "@/lib/maintenance";
import type { Result } from "@/server/errors";
import { FIELD_CLASS, messagesOf, SelectField } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

type Run = (input: Record<string, unknown>) => Promise<Result<unknown>>;

export interface TicketActionsProps {
  orgSlug: string;
  ticketId: string;
  status: TicketStatus;
  priority: TicketPriority;
  assigneeMembershipId: string | null;
  /** What the caller may do now (from `getTicket`). */
  can: {
    assign: boolean;
    setPriority: boolean;
    start: boolean;
    resolve: boolean;
    close: boolean;
    reopen: boolean;
  };
  assignees: readonly { membershipId: string; name: string; role: string }[];
  actions: {
    assign: Run;
    setPriority: Run;
    updateStatus: Run;
    close: Run;
    reopen: Run;
  };
}

/**
 * The actions a person may take on a ticket (F12.1), each a small form: assign, priority,
 * start, resolve (with a required note), close (a reason unless resolved) and reopen. Every
 * status action sends the status the screen showed, so a stale screen is refused with "This
 * ticket changed meanwhile". Notes go on the timeline and are visible to the resident.
 */
export function TicketActionsPanel(props: TicketActionsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [assignee, setAssignee] = useState(props.assigneeMembershipId ?? "");
  const [priority, setPriority] = useState<string>(props.priority);
  const [resolveNote, setResolveNote] = useState("");
  const [closeReason, setCloseReason] = useState("");
  const [closeNote, setCloseNote] = useState("");
  const [reopenReason, setReopenReason] = useState("");

  const { can } = props;
  if (!Object.values(can).some(Boolean)) return null;

  function run(
    call: Run,
    input: Record<string, unknown>,
    done: string,
    event?: FormEvent<HTMLFormElement>,
  ) {
    event?.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await call({
        orgSlug: props.orgSlug,
        ticketId: props.ticketId,
        ...input,
      });
      if (result.ok) {
        setMessage(null);
        setFieldErrors({});
        toast({ title: done });
        router.refresh();
        return;
      }
      const messages = messagesOf(result);
      setFieldErrors(messages);
      setMessage(messages._form ?? null);
    });
  }

  const from = props.status;

  return (
    <section aria-labelledby="actions" className="mt-8 rounded-lg border bg-card p-5">
      <h2 id="actions" className="font-heading text-xl font-semibold">
        Actions
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Notes you write appear on the timeline and are visible to the resident.
      </p>
      {message ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {message}
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-6">
        {can.assign ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) =>
              run(
                props.actions.assign,
                { assigneeMembershipId: assignee, fromStatus: from },
                "Ticket assigned.",
                event,
              )
            }
          >
            <div className="min-w-56 flex-1">
              <SelectField
                label={props.assigneeMembershipId ? "Reassign to" : "Assign to"}
                name="assignee"
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
                placeholder="Choose a person"
                options={props.assignees.map((member) => ({
                  value: member.membershipId,
                  label: `${member.name} (${member.role})`,
                }))}
                error={fieldErrors.assigneeMembershipId}
              />
            </div>
            <Button type="submit" disabled={pending || assignee === ""}>
              {props.assigneeMembershipId ? "Reassign" : "Assign"}
            </Button>
          </form>
        ) : null}

        {can.setPriority ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) =>
              run(props.actions.setPriority, { priority }, "Priority changed.", event)
            }
          >
            <div className="min-w-56 flex-1">
              <SelectField
                label="Priority"
                name="priority"
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
                options={TICKET_PRIORITIES.map((p) => ({
                  value: p,
                  label: TICKET_PRIORITY_LABELS[p],
                }))}
                hint="Raising to Emergency emails the property's managers."
                error={fieldErrors.priority}
              />
            </div>
            <Button
              type="submit"
              variant="secondary"
              disabled={pending || priority === props.priority}
            >
              Change priority
            </Button>
          </form>
        ) : null}

        {can.start ? (
          <div>
            <Button
              type="button"
              disabled={pending}
              onClick={() =>
                run(
                  props.actions.updateStatus,
                  { action: "start", fromStatus: from },
                  "Work started.",
                )
              }
            >
              Start work
            </Button>
          </div>
        ) : null}

        {can.resolve ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) =>
              run(
                props.actions.updateStatus,
                { action: "resolve", fromStatus: from, note: resolveNote },
                "Ticket resolved.",
                event,
              )
            }
          >
            <Label htmlFor="resolve-note">How was it resolved?</Label>
            <textarea
              id="resolve-note"
              value={resolveNote}
              onChange={(event) => setResolveNote(event.target.value)}
              rows={3}
              maxLength={1000}
              aria-invalid={fieldErrors.note ? true : undefined}
              className={`${FIELD_CLASS} h-auto py-2`}
            />
            {fieldErrors.note ? (
              <p className="text-sm text-destructive">{fieldErrors.note}</p>
            ) : null}
            <div>
              <Button type="submit" disabled={pending}>
                Mark resolved
              </Button>
            </div>
          </form>
        ) : null}

        {can.close ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) =>
              run(
                props.actions.close,
                {
                  fromStatus: from,
                  ...(closeReason ? { reason: closeReason } : {}),
                  note: closeNote,
                },
                "Ticket closed.",
                event,
              )
            }
          >
            {from !== "resolved" ? (
              <SelectField
                label="Close without a resolution because"
                name="closeReason"
                value={closeReason}
                onChange={(event) => setCloseReason(event.target.value)}
                placeholder="Choose a reason"
                options={CLOSE_REASONS.map((r) => ({ value: r, label: CLOSE_REASON_LABELS[r] }))}
                error={fieldErrors.reason}
              />
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="close-note">Note (optional)</Label>
              <textarea
                id="close-note"
                value={closeNote}
                onChange={(event) => setCloseNote(event.target.value)}
                rows={2}
                maxLength={1000}
                className={`${FIELD_CLASS} h-auto py-2`}
              />
            </div>
            <div>
              <Button type="submit" variant="secondary" disabled={pending}>
                {from === "resolved" ? "Close ticket" : "Close without resolution"}
              </Button>
            </div>
          </form>
        ) : null}

        {can.reopen ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) =>
              run(
                props.actions.reopen,
                { fromStatus: from, reason: reopenReason },
                "Ticket reopened.",
                event,
              )
            }
          >
            <Label htmlFor="reopen-reason">Why reopen?</Label>
            <textarea
              id="reopen-reason"
              value={reopenReason}
              onChange={(event) => setReopenReason(event.target.value)}
              rows={2}
              maxLength={1000}
              aria-invalid={fieldErrors.reason ? true : undefined}
              className={`${FIELD_CLASS} h-auto py-2`}
            />
            {fieldErrors.reason ? (
              <p className="text-sm text-destructive">{fieldErrors.reason}</p>
            ) : null}
            <div>
              <Button type="submit" variant="secondary" disabled={pending}>
                Reopen ticket
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </section>
  );
}
