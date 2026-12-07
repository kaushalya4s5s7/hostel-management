"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, postAuth, tooManyTries } from "./auth-api";
import { TextField } from "./text-field";

type SecondFactor = "totp" | "backup";

/** One message for an unknown email and a wrong password (AC4): no account enumeration. */
const WRONG_CREDENTIALS =
  "That email and password don't match an account. Check both and try again.";

/**
 * Sign-in by email and password (AC4). Posts to Better Auth's route so its limits apply; a
 * failed attempt keeps the email, clears the password and moves focus to the message. When
 * the account has two-step sign-in on, the password step returns a challenge instead of a
 * session, and the form asks for a code from the authenticator app or an unused backup code
 * (AC6).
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
  const [secondFactor, setSecondFactor] = useState<SecondFactor | null>(null);
  const [code, setCode] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);

  function fail(message: string) {
    setError(message);
    requestAnimationFrame(() => alertRef.current?.focus());
  }

  function signedIn() {
    // The page asked for, or the landing: /orgs forwards to the organisation, the
    // picker or the resident portal (ticket 04).
    router.push(next ?? "/orgs");
    router.refresh();
  }

  function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !secondFactor) return;
    const value = code.trim();
    if (!value) return fail("Enter the code.");
    startTransition(async () => {
      const result =
        secondFactor === "totp"
          ? await postAuth("/two-factor/verify-totp", { code: value.replace(/\s/g, "") })
          : await postAuth("/two-factor/verify-backup-code", { code: value });
      if (result.ok) return signedIn();
      setCode("");
      if (
        result.code === "INVALID_TWO_FACTOR_COOKIE" ||
        result.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE"
      ) {
        // The challenge expired or used up its tries: start again from the password.
        setSecondFactor(null);
        setPassword("");
        return fail("Please enter your password again to sign in.");
      }
      fail(
        result.status === 429
          ? tooManyTries(result.retryAfterSeconds)
          : result.status === 401
            ? secondFactor === "totp"
              ? "That code didn't work. Enter the newest code from your app."
              : "That backup code isn't valid or has already been used."
            : GENERIC_FAILURE,
      );
    });
  }

  function switchFactor() {
    setSecondFactor(secondFactor === "totp" ? "backup" : "totp");
    setCode("");
    setError(null);
    requestAnimationFrame(() => codeRef.current?.focus());
  }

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
        const data = result.data as { twoFactorRedirect?: unknown } | null;
        if (data?.twoFactorRedirect === true) {
          // AC6: the password was right; now the second factor.
          setPassword("");
          setError(null);
          setSecondFactor("totp");
          requestAnimationFrame(() => codeRef.current?.focus());
          return;
        }
        return signedIn();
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

  if (secondFactor) {
    return (
      <form onSubmit={onCode} noValidate className="flex flex-col gap-5">
        <p
          role="status"
          className="rounded-xl bg-accent px-3.5 py-2.5 text-sm text-accent-foreground"
        >
          {secondFactor === "totp"
            ? "Enter the 6-digit code from your authenticator app."
            : "Enter one of your backup codes. Each code works once."}
        </p>
        {error ? (
          <p
            ref={alertRef}
            role="alert"
            tabIndex={-1}
            className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        <TextField
          ref={codeRef}
          label={secondFactor === "totp" ? "Authentication code" : "Backup code"}
          name="code"
          inputMode={secondFactor === "totp" ? "numeric" : "text"}
          autoComplete="one-time-code"
          autoCapitalize="off"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Checking…" : "Verify and sign in"}
        </Button>
        <Button type="button" variant="link" className="self-start px-0" onClick={switchFactor}>
          {secondFactor === "totp" ? "Use a backup code instead" : "Use the authenticator app"}
        </Button>
      </form>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {notice ? (
        <p
          role="status"
          className="rounded-xl bg-accent px-3.5 py-2.5 text-sm text-accent-foreground"
        >
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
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
