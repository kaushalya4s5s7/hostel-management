"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { TextField } from "./text-field";

/**
 * Asks for a reset code (AC5). The answer is the same whether or not the account exists, so
 * the next step is always the reset page.
 */
export function ForgotPasswordForm({
  rememberEmail,
}: {
  rememberEmail: (input: { email: string }) => Promise<Result<null>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!email.trim()) {
      setError("Enter the email address of your account.");
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus(),
      );
      return;
    }
    startTransition(async () => {
      const result = await postAuth("/email-otp/request-password-reset", { email });
      if (result.ok) {
        await rememberEmail({ email });
        router.push("/reset-password");
        return;
      }
      setError(
        result.status === 429
          ? tooManyTries(result.retryAfterSeconds)
          : result.code === "INVALID_EMAIL"
            ? "Enter an email address like name@example.com."
            : GENERIC_FAILURE,
      );
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus(),
      );
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={error ?? undefined}
        required
      />
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Sending…" : "Send a reset code"}
      </Button>
      <p className="text-sm text-muted-foreground">
        Remembered it?{" "}
        <Link href="/sign-in" className="text-primary underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </form>
  );
}
