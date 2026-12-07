"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type FormEvent,
} from "react";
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
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_TITLE_MAX } from "@/lib/notifications";
import { ORG_ROLE_LABELS, ORG_ROLES, type OrgRole } from "@/lib/roles";
import type { AudiencePreview } from "@/server/communications";
import type { Result } from "@/server/errors";

export interface PropertyOption {
  id: string;
  name: string;
}

/**
 * Publish an announcement (F13.1): properties and roles, title, plain-text body and the urgent
 * switch, with a live audience preview and a confirm dialog that repeats the total. One
 * idempotency key per form, so a double click or a retry creates one announcement. Keeps the
 * input after a failure, focuses the first error and disables the submit while pending.
 */
export function AnnouncementForm({
  orgSlug,
  properties,
  preview,
  submit,
  schedule,
}: {
  orgSlug: string;
  properties: readonly PropertyOption[];
  preview: (input: Record<string, unknown>) => Promise<Result<AudiencePreview>>;
  submit: (input: Record<string, unknown>) => Promise<Result<{ announcementId: string }>>;
  schedule: (
    input: Record<string, unknown>,
  ) => Promise<Result<{ scheduledAnnouncementId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [propertyIds, setPropertyIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<OrgRole[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<AudiencePreview | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState("");
  // The browser's time zone, named beside the field (known only on the client).
  const zone = useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => "",
  );

  // The live audience preview: the same query the publish uses, after a short pause.
  useEffect(() => {
    if (propertyIds.length === 0 || roles.length === 0) return;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await preview({ orgSlug, propertyIds, roles, urgent });
      if (!current) return;
      if (result.ok) {
        setCounts(result.data);
        setCountsError(null);
      } else {
        setCounts(null);
        setCountsError(result.error.message);
      }
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [orgSlug, preview, propertyIds, roles, urgent]);

  const shownCounts = propertyIds.length > 0 && roles.length > 0 ? counts : null;
  const toggle = <T extends string>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const problems: Record<string, string> = {};
    if (propertyIds.length === 0) problems.propertyIds = "Choose at least one property.";
    if (roles.length === 0) problems.roles = "Choose at least one role.";
    if (!title.trim()) problems.title = "Enter a title.";
    if (!body.trim()) problems.body = "Write the announcement.";
    if (later && (!when || Number.isNaN(new Date(when).getTime()))) {
      problems.publishAt = "Pick a date and time.";
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstProblem(formRef.current);
      return;
    }
    setConfirming(true);
  }

  function publish() {
    startTransition(async () => {
      if (later) {
        const scheduled = await schedule({
          orgSlug,
          propertyIds,
          roles,
          title,
          body,
          urgent,
          idempotencyKey: key,
          publishAt: new Date(when).toISOString(),
        });
        if (scheduled.ok) {
          setErrors({});
          toast({ title: "Announcement scheduled." });
          router.push(`/o/${orgSlug}/announcements`);
          return;
        }
        setConfirming(false);
        setErrors(messagesOf(scheduled));
        focusFirstProblem(formRef.current);
        return;
      }
      const result = await submit({
        orgSlug,
        propertyIds,
        roles,
        title,
        body,
        urgent,
        idempotencyKey: key,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: "Announcement published." });
        router.push(`/o/${orgSlug}/announcements/${result.data.announcementId}`);
        return;
      }
      setConfirming(false);
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  const total = shownCounts?.total ?? null;
  return (
    <>
      <form ref={formRef} onSubmit={review} noValidate className="flex max-w-2xl flex-col gap-6">
        <FormAlert message={errors._form} />
        <p className="rounded-xl bg-muted px-3.5 py-2.5 text-sm">
          Everyone in the audience can read this. Don&apos;t include personal details.
        </p>

        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">Properties</legend>
          {properties.map((property) => (
            <label key={property.id} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5"
                checked={propertyIds.includes(property.id)}
                onChange={() => setPropertyIds((current) => toggle(current, property.id))}
              />
              {property.name}
            </label>
          ))}
          {errors.propertyIds ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.propertyIds}
            </p>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">Send to these roles</legend>
          {ORG_ROLES.map((role) => (
            <label key={role} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5"
                checked={roles.includes(role)}
                onChange={() => setRoles((current) => toggle(current, role))}
              />
              {ORG_ROLE_LABELS[role]}
            </label>
          ))}
          {errors.roles ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.roles}
            </p>
          ) : null}
        </fieldset>

        <div aria-live="polite" className="rounded-panel border bg-card p-4 text-sm">
          {shownCounts ? (
            <>
              <p className="font-medium">
                {shownCounts.total} {shownCounts.total === 1 ? "person" : "people"} will receive
                this
              </p>
              <p className="mt-1 text-muted-foreground">
                {shownCounts.staff} staff and {shownCounts.residents} residents;{" "}
                {shownCounts.emails} will also get an email.
                {shownCounts.withoutPortal > 0
                  ? ` ${shownCounts.withoutPortal} residents have no portal account yet.`
                  : ""}
              </p>
            </>
          ) : countsError ? (
            <p className="text-destructive">{countsError}</p>
          ) : (
            <p className="text-muted-foreground">Choose properties and roles to see who gets it.</p>
          )}
        </div>

        <TextField
          label="Title"
          name="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={errors.title}
          maxLength={ANNOUNCEMENT_TITLE_MAX}
          autoComplete="off"
          required
        />
        <div className="flex flex-col gap-2">
          <Label htmlFor="body">Announcement</Label>
          <textarea
            id="body"
            name="body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={8}
            maxLength={ANNOUNCEMENT_BODY_MAX}
            required
            aria-invalid={errors.body ? true : undefined}
            aria-describedby={errors.body ? "body-error" : "body-hint"}
            className={`${FIELD_CLASS} h-auto py-2`}
          />
          <p id="body-hint" className="text-sm text-muted-foreground">
            Plain text; line breaks are kept. {body.length} of {ANNOUNCEMENT_BODY_MAX} characters.
          </p>
          {errors.body ? (
            <p id="body-error" className="text-sm text-destructive">
              {errors.body}
            </p>
          ) : null}
        </div>

        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-5"
            checked={urgent}
            onChange={(event) => setUrgent(event.target.checked)}
          />
          <span>
            <span className="font-medium">Urgent</span>
            <span className="block text-muted-foreground">
              For safety and service disruption (water, power, security). Urgent announcements email
              everyone, even people who turned announcement emails off.
            </span>
          </span>
        </label>

        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">When</legend>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="radio"
              name="when"
              className="size-5"
              checked={!later}
              onChange={() => setLater(false)}
            />
            Send now
          </label>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="radio"
              name="when"
              className="size-5"
              checked={later}
              onChange={() => setLater(true)}
            />
            Send later
          </label>
          {later ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="publishAt">Date and time{zone ? ` (${zone})` : ""}</Label>
              <input
                id="publishAt"
                name="publishAt"
                type="datetime-local"
                value={when}
                onChange={(event) => setWhen(event.target.value)}
                aria-invalid={errors.publishAt ? true : undefined}
                aria-describedby="publishAt-hint"
                className={FIELD_CLASS}
              />
              <p id="publishAt-hint" className="text-sm text-muted-foreground">
                At least 5 minutes from now. The audience is counted again when it is sent.
              </p>
              {errors.publishAt ? (
                <p role="alert" className="text-sm text-destructive">
                  {errors.publishAt}
                </p>
              ) : null}
            </div>
          ) : null}
        </fieldset>

        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : later ? "Review and schedule" : "Review and publish"}
          </Button>
        </div>
      </form>

      <Dialog open={confirming} onOpenChange={(next) => !pending && setConfirming(next)}>
        <DialogContent>
          <DialogTitle>
            {later
              ? `Send on ${when ? new Date(when).toLocaleString("en-IN") : "…"}${zone ? ` (${zone})` : ""}?`
              : total === null
                ? "Send this announcement?"
                : `Send to ${total} ${total === 1 ? "person" : "people"}?`}
          </DialogTitle>
          <DialogDescription>
            {later
              ? "Until then you can cancel it from the Scheduled list; it can't be edited. Who receives it is counted again when it is sent."
              : "An announcement can&apos;t be edited or withdrawn once it is published."}
            {urgent
              ? " Sends email to everyone, even those who turned announcement emails off."
              : ""}
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Back
              </Button>
            </DialogClose>
            <Button type="button" onClick={publish} disabled={pending}>
              {pending ? "Saving…" : later ? "Schedule" : "Publish"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
