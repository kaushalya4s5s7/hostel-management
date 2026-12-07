"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { PasswordField } from "./password-field";
import { TextField } from "./text-field";
import { focusWhenReady } from "@/lib/focus";

type Field = "email" | "code" | "password";

/**
 * Step 2 of a reset (AC5): the code from the email and a new password. The server applies the
 * password policy and, on success, ends every session of the account.
 */
export function ResetPasswordForm({
  defaultEmail,
  validMinutes,
  minPasswordLength,
  maxPasswordLength,
}: {
  defaultEmail: string;
  validMinutes: number;
  minPasswordLength: number;
  maxPasswordLength: number;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState(defaultEmail);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const fail = (field: Field, message: string) => {
    setError({ field, message });
    focusWhenReady(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']"));
  };

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!email.trim()) return fail("email", "Enter the email address of your account.");
    if (!/^[0-9]{6}$/.test(code.trim()))
      return fail("code", "Enter the 6-digit code from the email.");
    if (!password) return fail("password", "Choose a new password.");
    startTransition(async () => {
      const result = await postAuth("/email-otp/reset-password", {
        email,
        otp: code.trim(),
        password,
      });
      if (result.ok) {
        router.push("/sign-in?notice=reset");
        return;
      }
      setPassword("");
      if (result.status === 429) return fail("code", tooManyTries(result.retryAfterSeconds));
      if (result.code === "WEAK_PASSWORD") {
        return fail("password", result.message ?? "Choose a stronger password.");
      }
      if (result.code === "INVALID_OTP") {
        setCode("");
        return fail("code", "This code is wrong or has expired. Request a new one.");
      }
      if (result.code === "INVALID_EMAIL") {
        return fail("email", "Enter an email address like name@example.com.");
      }
      fail("code", GENERIC_FAILURE);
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
        error={error?.field === "email" ? error.message : undefined}
        required
      />
      <TextField
        label="Reset code"
        name="code"
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        hint={`6 digits, valid for ${validMinutes} minutes.`}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
        error={error?.field === "code" ? error.message : undefined}
        required
      />
      <PasswordField
        label="New password"
        name="new-password"
        value={password}
        onChange={setPassword}
        minLength={minPasswordLength}
        maxLength={maxPasswordLength}
        error={error?.field === "password" ? error.message : undefined}
      />
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Saving…" : "Set new password"}
      </Button>
      <p className="text-sm text-muted-foreground">
        No code?{" "}
        <Link href="/forgot-password" className="text-primary underline underline-offset-4">
          Send a new one
        </Link>
      </p>
    </form>
  );
}
