"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { ORG_ROLE_LABELS, type OrgRole } from "@/lib/roles";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { TextField } from "@/components/auth/text-field";
import { focusWhenReady } from "@/lib/focus";

type Fields = { email: string; role: OrgRole | "" };
type FieldErrors = Partial<Record<"email" | "role" | "_form", string>>;

/**
 * Invite a member of staff (AC10, AC21 rules): email and a role the inviter may give. Keeps the
 * input after a failure, focuses the first error, one request per double click.
 */
export function InviteStaffForm({
  orgSlug,
  roles,
  submit,
}: {
  orgSlug: string;
  roles: readonly OrgRole[];
  submit: (input: {
    orgSlug: string;
    email: string;
    role: string;
  }) => Promise<Result<{ mailed: boolean }>>;
}) {
  const router = useRouter();
  const roleId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [fields, setFields] = useState<Fields>({ email: "", role: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ orgSlug, email: fields.email, role: fields.role });
      if (result.ok) {
        toast({
          title: result.data.mailed
            ? `Invitation sent to ${fields.email.trim()}.`
            : "Invitation saved, but the email could not be sent. Use Re-send to try again.",
        });
        setFields({ email: "", role: "" });
        setErrors({});
        router.refresh();
        return;
      }
      const next: FieldErrors = {};
      for (const [key, messages] of Object.entries(result.error.fieldErrors ?? {})) {
        if (key === "email" || key === "role") next[key] = messages[0];
      }
      if (result.error.code === "ROLE_NOT_ASSIGNABLE") next.role = result.error.message;
      if (result.error.code === "ALREADY_MEMBER") next.email = result.error.message;
      if (Object.keys(next).length === 0) next._form = result.error.message;
      setErrors(next);
      focusWhenReady(
        () =>
          formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']") ??
          formRef.current?.querySelector<HTMLElement>("[role='alert']"),
      );
    });
  }

  const roleError = errors.role;
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {errors._form ? (
        <p role="alert" tabIndex={-1} className="text-sm text-destructive">
          {errors._form}
        </p>
      ) : null}
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="off"
        inputMode="email"
        value={fields.email}
        onChange={(e) => setFields((f) => ({ ...f, email: e.target.value }))}
        error={errors.email}
        required
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor={roleId}>Role</Label>
        <select
          id={roleId}
          name="role"
          value={fields.role}
          onChange={(e) => setFields((f) => ({ ...f, role: e.target.value as OrgRole }))}
          aria-invalid={roleError ? true : undefined}
          aria-describedby={roleError ? `${roleId}-error` : undefined}
          required
          className="h-11 rounded-xl border border-input bg-card px-3.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive"
        >
          <option value="" disabled>
            Choose a role
          </option>
          {roles.map((role) => (
            <option key={role} value={role}>
              {ORG_ROLE_LABELS[role]}
            </option>
          ))}
        </select>
        {roleError ? (
          <p id={`${roleId}-error`} className="text-sm text-destructive">
            {roleError}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={pending} aria-disabled={pending} className="self-start">
        {pending ? "Sending…" : "Send invitation"}
      </Button>
    </form>
  );
}
