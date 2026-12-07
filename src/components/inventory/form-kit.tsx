"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, type ComponentProps } from "react";
import { PLAN_LIMIT_HINT } from "@/lib/plan-limit";
import type { Result } from "@/server/errors";
import { Label } from "@/components/ui/label";

/** The first message per field of a failed result; whole-form problems go under `_form`. */
export type FieldMessages = Record<string, string>;

export function messagesOf(result: Extract<Result<unknown>, { ok: false }>): FieldMessages {
  const messages: FieldMessages = {};
  for (const [key, list] of Object.entries(result.error.fieldErrors ?? {})) {
    if (list[0]) messages[key] = list[0];
  }
  if (Object.keys(messages).length === 0) messages._form = result.error.message;
  return messages;
}

/** Moves focus to the first invalid field (or the form alert) after the errors render. */
export function focusFirstProblem(form: HTMLFormElement | null) {
  requestAnimationFrame(() => {
    const target =
      form?.querySelector<HTMLElement>("[aria-invalid='true']") ??
      form?.querySelector<HTMLElement>("[role='alert']");
    target?.focus();
  });
}

export const FIELD_CLASS =
  "h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive";

export function FormAlert({ message }: { message: string | undefined }) {
  const pathname = usePathname();
  if (!message) return null;
  // A plan-limit error links to the Plan and usage page of the organisation in the URL.
  const orgSlug = message.includes(PLAN_LIMIT_HINT) ? /^\/o\/([^/]+)/.exec(pathname)?.[1] : null;
  return (
    <p
      role="alert"
      tabIndex={-1}
      className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
    >
      {message}
      {orgSlug ? (
        <>
          {" "}
          <Link href={`/o/${orgSlug}/plan`} className="font-medium underline underline-offset-4">
            Open Plan and usage
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function SelectField({
  label,
  options,
  error,
  hint,
  placeholder,
  ...select
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  error?: string | undefined;
  hint?: string;
  placeholder?: string;
} & ComponentProps<"select">) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={FIELD_CLASS}
        {...select}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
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

/** A form field's text as the number the action takes; blank is `null` (the service says so). */
export function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A comma- or line-separated field as a list of trimmed, non-empty entries. */
export function splitList(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}
