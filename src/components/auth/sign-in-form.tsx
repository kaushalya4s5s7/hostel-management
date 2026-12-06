"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { TextField } from "./text-field";

/** One message for an unknown email and a wrong password (AC4): no account enumeration. */
const WRONG_CREDENTIALS =
  "That email and password don't match an account. Check both and try again.";

/**
 * Sign-in by email and password (AC4). Posts to Better Auth's route so its limits apply; a
 * failed attempt keeps the email, clears the password and moves focus to the message.
 */
export function SignInForm({
  next,
  notice,
  rememberUnverified,
}: {
  next: string | null;
  notice: string | null;
  rememberUnverified: (input: { email: string }) => Promise<Result<null>>;
}) {
  const router = useRouter();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      requestAnimationFrame(() => alertRef.current?.focus());
      return;
    }
    startTransition(async () => {
      const result = await postAuth("/sign-in/email", { email, password });
      if (result.ok) {
        // The page asked for, or the landing: /orgs forwards to the organisation, the
        // picker or the resident portal (ticket 04).
        router.push(next ?? "/orgs");
        router.refresh();
        return;
      }
      if (result.code === "EMAIL_NOT_VERIFIED") {
        // A new code was sent; finish verification first (AC3).
        await rememberUnverified({ email });
        router.push("/verify-email");
        return;
      }
      setPassword("");
      setError(
        result.status === 429
          ? tooManyTries(result.retryAfterSeconds)
          : result.status === 401
            ? WRONG_CREDENTIALS
            : GENERIC_FAILURE,
      );
      requestAnimationFrame(() => alertRef.current?.focus());
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p ref={alertRef} role="alert" tabIndex={-1} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      <Button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      <p className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
        <Link href="/forgot-password" className="text-primary underline underline-offset-4">
          Forgot your password?
        </Link>
        <Link href="/sign-up" className="text-primary underline underline-offset-4">
          Create an account
        </Link>
      </p>
    </form>
  );
}
