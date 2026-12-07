"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { signInPath } from "@/lib/next-path";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { PasswordField } from "@/components/auth/password-field";
import { TextField } from "@/components/auth/text-field";
import { focusWhenReady } from "@/lib/focus";

type Accepted = { orgSlug: string; newAccount: boolean; portal?: true };
type Input = { token: string; name?: string; password?: string };
type Fields = { name: string; password: string };
type FieldErrors = Partial<Record<keyof Fields | "_form", string>>;

/**
 * Accept an invitation (AC11, AC21 rules). `newAccount`: a name and a password for the invited
 * role's minimum; otherwise one button for the signed-in invitee. A failed submit keeps the
 * name, clears the password and moves focus to the first error; the button is disabled while
 * the request runs (one request per double click).
 */
export function AcceptInvitationForm({
  token,
  newAccount,
  submit,
  minPasswordLength,
  maxPasswordLength,
}: {
  token: string;
  newAccount: boolean;
  submit: (input: Input) => Promise<Result<Accepted>>;
  minPasswordLength: number;
  maxPasswordLength: number;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [fields, setFields] = useState<Fields>({ name: "", password: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [created, setCreated] = useState<{ orgSlug: string; portal: boolean } | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit(newAccount ? { token, ...fields } : { token });
      if (result.ok) {
        const portal = result.data.portal === true;
        if (result.data.newAccount) setCreated({ orgSlug: result.data.orgSlug, portal });
        // A resident continues in the portal's onboarding (F4.3), staff in the organisation.
        else router.push(portal ? "/portal/onboarding" : `/o/${result.data.orgSlug}`);
        return;
      }
      const next: FieldErrors = {};
      for (const [key, messages] of Object.entries(result.error.fieldErrors ?? {})) {
        if (key === "name" || key === "password") next[key] = messages[0];
      }
      if (Object.keys(next).length === 0) next._form = result.error.message;
      setErrors(next);
      setFields((f) => ({ ...f, password: "" }));
      focusWhenReady(
        () =>
          formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']") ??
          formRef.current?.querySelector<HTMLElement>("[role='alert']"),
      );
    });
  }

  if (created) {
    return (
      <div className="flex flex-col gap-4" role="status">
        <p className="font-medium">Your account is ready.</p>
        <p className="text-muted-foreground">Sign in with your email and new password.</p>
        <Button asChild>
          <Link href={signInPath(created.portal ? "/portal/onboarding" : `/o/${created.orgSlug}`)}>
            Sign in
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {errors._form ? (
        <p
          role="alert"
          tabIndex={-1}
          className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          {errors._form}
        </p>
      ) : null}
      {newAccount ? (
        <>
          <TextField
            label="Your name"
            name="name"
            autoComplete="name"
            value={fields.name}
            onChange={(e) => setFields((f) => ({ ...f, name: e.target.value }))}
            error={errors.name}
            required
          />
          <PasswordField
            value={fields.password}
            onChange={(password) => setFields((f) => ({ ...f, password }))}
            minLength={minPasswordLength}
            maxLength={maxPasswordLength}
            error={errors.password}
          />
        </>
      ) : null}
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Accepting…" : newAccount ? "Create account and join" : "Accept invitation"}
      </Button>
    </form>
  );
}
