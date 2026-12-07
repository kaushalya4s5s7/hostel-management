"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { PasswordField } from "./password-field";
import { TextField } from "./text-field";
import { focusWhenReady } from "@/lib/focus";

type Fields = { name: string; email: string; password: string; orgName: string };
type FieldErrors = Partial<Record<keyof Fields | "_form", string>>;

/**
 * Owner sign-up (AC21 rules). Fields are controlled, so a failed submit keeps what was typed
 * except the password, which is cleared; the button is disabled while the request runs, so a
 * double click sends one request; focus moves to the first error.
 */
export function SignUpForm({
  submit,
  minPasswordLength,
  maxPasswordLength,
}: {
  submit: (input: Fields) => Promise<Result<{ email: string }>>;
  minPasswordLength: number;
  maxPasswordLength: number;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [fields, setFields] = useState<Fields>({ name: "", email: "", password: "", orgName: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, startTransition] = useTransition();

  const set = (key: keyof Fields) => (value: string) => setFields((f) => ({ ...f, [key]: value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit(fields);
      if (result.ok) {
        router.push("/verify-email");
        return;
      }
      const next: FieldErrors = {};
      for (const [key, messages] of Object.entries(result.error.fieldErrors ?? {})) {
        next[key as keyof FieldErrors] = messages[0];
      }
      if (Object.keys(next).length === 0) next._form = result.error.message;
      setErrors(next);
      setFields((f) => ({ ...f, password: "" }));
      // After React renders the messages: focus the first field that has one.
      focusWhenReady(
        () =>
          formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']") ??
          formRef.current?.querySelector<HTMLElement>("[role='alert']"),
      );
    });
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
      <TextField
        label="Your name"
        name="name"
        autoComplete="name"
        value={fields.name}
        onChange={(e) => set("name")(e.target.value)}
        error={errors.name}
        required
      />
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        value={fields.email}
        onChange={(e) => set("email")(e.target.value)}
        error={errors.email}
        required
      />
      <PasswordField
        value={fields.password}
        onChange={set("password")}
        minLength={minPasswordLength}
        maxLength={maxPasswordLength}
        error={errors.password}
      />
      <TextField
        label="Hostel or PG name"
        name="orgName"
        autoComplete="organization"
        hint="Your organisation's web address is made from this name."
        value={fields.orgName}
        onChange={(e) => set("orgName")(e.target.value)}
        error={errors.orgName}
        required
      />
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Creating your account…" : "Create account"}
      </Button>
      <p className="text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/sign-in" className="text-primary underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </form>
  );
}
